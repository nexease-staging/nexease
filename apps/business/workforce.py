"""Workforce overview, full-register exports and private payslip downloads."""
from io import BytesIO, StringIO
import csv, re
from zipfile import ZipFile, ZIP_DEFLATED
from datetime import date
from django.http import HttpResponse
from django.views.decorators.http import require_http_methods
from mongoengine.errors import ValidationError
from apps.core.api.decorators import api_login_required
from apps.core.services.api_response_service import APIResponseService as R
from .views import permitted, workbook_response
from .models import BusinessRecord as Record
from .schema import SCHEMAS
from .print_documents import payslip_pdf

def binary(blob,mime,name):
    r=HttpResponse(blob,content_type=mime);r['Content-Disposition']='attachment; filename="'+name+'"';r['Cache-Control']='no-store';return r

@api_login_required
@require_http_methods(['GET'])
def overview(request):
    org=request.api_organization;data={}
    if permitted(request,'payroll.read'):
        data.update(employees=Record.objects(organization=org,kind='employees',data__active=True).count(),pending_leave=Record.objects(organization=org,kind='leave_requests',data__status='requested').count(),draft_payruns=Record.objects(organization=org,kind='payruns',data__status='draft').count())
    if permitted(request,'labour.read'):
        today=date.today().isoformat()
        data.update(sites=Record.objects(organization=org,kind='sites',data__active=True).count(),assignments=Record.objects(organization=org,kind='assignments',data__status='active',data__start_date__lte=today,data__end_date__gte=today).count(),pending_timesheets=Record.objects(organization=org,kind='timesheets',data__status='draft').count())
    if not data:return R.forbidden(message='Workforce permission required.',request=request)
    return R.success(data=data,request=request)

@api_login_required
@require_http_methods(['GET'])
def report(request,kind):
    if kind not in SCHEMAS or SCHEMAS[kind]['permission'] not in ('labour','payroll'):return R.not_found(message='Unknown workforce report.',request=request)
    if not permitted(request,SCHEMAS[kind]['permission']+'.read'):return R.forbidden(message='Permission denied.',request=request)
    try:
        fmt=request.GET.get('format','xlsx')
        if fmt not in ('xlsx','csv','pdf'):raise ValueError('Choose Excel, CSV or PDF.')
        fields=SCHEMAS[kind]['fields'];org=request.api_organization
        employees={str(e.id):e.data.get('name','') for e in Record.objects(organization=org,kind='employees')}
        sites={str(e.id):e.data.get('name','') for e in Record.objects(organization=org,kind='sites')}
        rows=[['Record ID']+[f['label'] for f in fields.values()]]
        for r in Record.objects(organization=org,kind=kind).order_by('created_at'):
            values=[]
            for k,f in fields.items():
                v=r.data.get(k,'')
                if f['type'] in ('employees','sites'):v=(employees if f['type']=='employees' else sites).get(str(v),v)
                values.append(v)
            rows.append([str(r.id)]+values)
        if fmt=='xlsx':return workbook_response({SCHEMAS[kind]['label'][:31]:rows},'NexEase-'+kind)
        if fmt=='csv':
            out=StringIO();writer=csv.writer(out)
            for row in rows:writer.writerow([("'"+str(v)) if str(v).lstrip().startswith(('=','+','-','@')) else v for v in row])
            return binary('\ufeff'+out.getvalue(),'text/csv; charset=utf-8','NexEase-'+kind+'.csv')
        # Vertical record cards keep wide registers readable, without dropping columns.
        from reportlab.platypus import SimpleDocTemplate,Paragraph,Spacer,Table,TableStyle
        from reportlab.lib.styles import getSampleStyleSheet
        from reportlab.lib import colors
        from xml.sax.saxutils import escape
        from .billing import settings
        from apps.finance.documents.branding import logo_story
        theme=settings(request.api_organization)
        styles=getSampleStyleSheet();styles['Title'].textColor=colors.HexColor(theme.get('accent_color') or '#047857');out=BytesIO();story=logo_story(theme)+[Paragraph(escape(SCHEMAS[kind]['label']),styles['Title'])]
        for row in rows[1:]:
            table=Table([[Paragraph(escape(str(k)),styles['Normal']),Paragraph(escape(str(v)),styles['Normal'])] for k,v in zip(rows[0],row)],colWidths=[190,320])
            table.setStyle(TableStyle([('VALIGN',(0,0),(-1,-1),'TOP'),('LINEBELOW',(0,0),(-1,-1),.2,colors.lightgrey)]));story += [table,Spacer(1,20)]
        if len(rows)==1:story.append(Paragraph('No records.',styles['Normal']))
        SimpleDocTemplate(out).build(story)
        return binary(out.getvalue(),'application/pdf','NexEase-'+kind+'.pdf')
    except (ValueError,ValidationError) as e:return R.validation_error(message=str(e),request=request)

@api_login_required
@require_http_methods(['GET'])
def payslips(request,run_id):
    if not permitted(request,'payroll.read'):return R.forbidden(message='Payroll read permission required.',request=request)
    try:
        run=Record.objects(organization=request.api_organization,kind='payruns',id=run_id).first()
        if not run:return R.not_found(message='Payroll not found.',request=request)
        if run.data['status'] not in ('approved','paid'):raise ValueError('Approve payroll before downloading payslips for distribution.')
        eid=request.GET.get('employee_id')
        if eid:
            row=next((r for r in run.data['rows'] if r['employee_id']==eid),None)
            if not row:return R.not_found(message='Employee not in this payroll.',request=request)
            return binary(payslip_pdf(request.api_organization,run,row),'application/pdf','Payslip-'+run.key+'-'+eid+'.pdf')
        selected=request.GET.get('employee_ids','')
        rows=run.data['rows']
        if selected:
            ids=set(selected.split(','))
            if len(ids)>100 or not ids.issubset({r['employee_id'] for r in rows}):raise ValueError('Select employees from this payroll, up to 100.')
            rows=[r for r in rows if r['employee_id'] in ids]
        out=BytesIO()
        with ZipFile(out,'w',ZIP_DEFLATED) as archive:
            for row in rows:
                code=re.sub(r'[^a-zA-Z0-9_-]','_',row['employee'].get('code','employee'))[:60]
                archive.writestr(code+'-'+row['employee_id']+'-'+run.key+'.pdf',payslip_pdf(request.api_organization,run,row))
        return binary(out.getvalue(),'application/zip','Payslips-'+run.key+'.zip')
    except (ValueError,ValidationError) as e:return R.validation_error(message=str(e),request=request)


@api_login_required
@require_http_methods(['GET'])
def summary(request):
    """Money position and month-to-date picture for the workforce dashboard.

    team: salary you still owe (approved/paid runs after payments) and advances your people still owe you.
    clients: unpaid workforce invoices and approved work not yet invoiced.
    month: this month's approved work value (what you can bill) against wages earned for the same days.
    """
    from decimal import Decimal
    from .payroll import amount, money, billable_value
    from .automation import advances, run_data, bounds
    org = request.api_organization
    can_pay, can_labour = permitted(request, 'payroll.read'), permitted(request, 'labour.read')
    if not (can_pay or can_labour):
        return R.forbidden(message='Workforce permission required.', request=request)
    today = date.today()
    month = request.GET.get('month') or today.strftime('%Y-%m')
    try:
        first, last = bounds(month)
    except (ValueError, TypeError) as e:
        return R.validation_error(message=str(e), request=request)
    employees = {str(e.id): e for e in Record.objects(organization=org, kind='employees')}
    data = {'month': month, 'as_of': today.isoformat()}
    zero = Decimal(0)

    if can_pay:
        people = {}
        runs = []
        for r in Record.objects(organization=org, kind='payruns').order_by('-key'):
            d = run_data(r)['data']
            if d['status'] in ('approved', 'paid'):
                for row in d['rows']:
                    p = people.setdefault(row['employee_id'], {'salary_due': zero, 'months': []})
                    due = amount(row['outstanding'])
                    if due:
                        p['salary_due'] += due
                        p['months'].append(r.key)
            if len(runs) < 6:
                runs.append({'month': r.key, 'status': d['status'], 'net_total': d['net_total'], 'outstanding': d.get('outstanding_total', '0.00'), 'employees': len(d['rows'])})
        rows = []
        for eid, e in employees.items():
            adv = sum((amount(a['outstanding']) for a in advances(org, eid)), zero)
            due = people.get(eid, {}).get('salary_due', zero)
            if not (e.data.get('active') or due or adv):
                continue
            rows.append({'employee_id': eid, 'name': e.data['name'], 'code': e.key, 'designation': e.data.get('designation', ''),
                         'salary_due': money(due), 'advance_due': money(adv), 'net': money(due - adv) if due >= adv else '-' + money(adv - due),
                         'months': sorted(people.get(eid, {}).get('months', []))})
        rows.sort(key=lambda x: (-(amount(x['salary_due']) + amount(x['advance_due'])), x['name']))
        salary = sum((amount(x['salary_due']) for x in rows), zero)
        adv = sum((amount(x['advance_due']) for x in rows), zero)
        data['team'] = {'salary_due': money(salary), 'advance_due': money(adv), 'people': rows,
                        'active': sum(1 for e in employees.values() if e.data.get('active'))}
        data['payruns'] = runs

    if can_labour:
        sites = {str(s.id): s for s in Record.objects(organization=org, kind='sites')}
        live = [a for a in Record.objects(organization=org, kind='assignments', data__status='active')
                if a.data['start_date'] <= today.isoformat() <= a.data['end_date']]
        present = {t.data['employee_id'] for t in Record.objects(organization=org, kind='timesheets', data__date=today.isoformat(), data__status='approved')}
        deployed = {a.data['employee_id'] for a in live}
        data['today'] = {'deployed': len(deployed), 'present': len(deployed & present), 'marked': len(present),
                         'pending_timesheets': Record.objects(organization=org, kind='timesheets', data__status='draft').count()}
        work = list(Record.objects(organization=org, kind='timesheets', data__status='approved', data__date__gte=first.isoformat(), data__date__lte=last.isoformat()))
        billable = sum((billable_value(w.data) for w in work if w.data.get('site_id')), zero)
        wages = zero
        for w in work:
            e = employees.get(w.data['employee_id'])
            if not e:
                continue
            rate = amount(e.data.get('rate', 0))
            basis = e.data.get('basis')
            hours = amount(w.data.get('hours', 0))
            if basis == 'daily':
                wages += rate if hours > 0 else zero
            elif basis == 'hourly':
                wages += rate * hours
            elif basis == 'monthly':
                wages += rate / Decimal(last.day) if hours > 0 else zero
            wages += amount(w.data.get('overtime_hours', 0)) * amount(e.data.get('overtime_rate', 0))
        data['month_work'] = {'billable': money(billable), 'wages': money(wages), 'days': len({(w.data['employee_id'], w.data['date']) for w in work})}
        if permitted(request, 'invoices.read'):
            from apps.sales.models import Invoice, Customer
            names = {c.code: c.name for c in Customer.objects(organization=org, code__in=[s.data.get('customer_code') for s in sites.values() if s.data.get('customer_code')])}
            site_rows = []
            unbilled_total = zero
            client_total = zero
            for sid, s in sites.items():
                invoices = list(Invoice.objects(organization=org, workforce_billing_key__startswith=sid + ':'))
                linked = {tid for i in invoices if i.status != 'CANCELLED' for tid in i.workforce_timesheet_ids}
                approved = list(Record.objects(organization=org, kind='timesheets', data__site_id=sid, data__status='approved'))
                unbilled = sum((billable_value(w.data) for w in approved if str(w.id) not in linked), zero)
                this_month = sum((billable_value(w.data) for w in approved if first.isoformat() <= w.data['date'] <= last.isoformat()), zero)
                outstanding = sum((Decimal(str(i.balance_due)) for i in invoices if i.status in ('ISSUED', 'PARTIALLY_PAID')), zero)
                drafts = sum(1 for i in invoices if i.status == 'DRAFT')
                if not (s.data.get('active') or unbilled or outstanding):
                    continue
                unbilled_total += unbilled
                client_total += outstanding
                site_rows.append({'site_id': sid, 'site': s.data['name'], 'customer_code': s.data.get('customer_code', ''),
                                  'client': names.get(s.data.get('customer_code', ''), ''), 'workers': sum(1 for a in live if a.data['site_id'] == sid), 'this_month': money(this_month),
                                  'unbilled': money(unbilled), 'outstanding': money(outstanding), 'drafts': drafts})
            site_rows.sort(key=lambda x: -(amount(x['unbilled']) + amount(x['outstanding'])))
            data['clients'] = {'outstanding': money(client_total), 'unbilled': money(unbilled_total), 'sites': site_rows}
    return R.success(data=data, request=request)
