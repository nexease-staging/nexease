import type {
  LucideIcon,
} from "lucide-react";

import {
  Archive,
  Contact,
  Database,
  ListChecks,
  Activity,
  ChartSpline,
  BookOpen,
  Scale,
  ArrowDownUp,
  Banknote,
  Boxes,
  Building2,
  ChartNoAxesCombined,
  CircleDollarSign,
  ClipboardList,
  FileMinus2,
  FileText,
  LayoutDashboard,
  Package,
  PackageCheck,
  ReceiptText,
  Settings,
  ShieldCheck,
  ShoppingCart,
  Tags,
  Truck,
  Undo2,
  UserRoundCog,
  Users,
  Wallet,
  Warehouse,
} from "lucide-react";

export interface NavigationItem {
  label: string;
  href: string;
  icon: LucideIcon;
  permission?: string;
}

export interface NavigationSection {
  label: string;
  items: NavigationItem[];
}

export const navigationSections:
  NavigationSection[] = [
    {label:"Barcode",items:[{label:"Barcode inventory",href:"/barcode",icon:Boxes,permission:"inventory.read"}]},
    {label:"Expenses",items:[{label:"Daily expenses",href:"/expenses",icon:ReceiptText,permission:"expenses.read"}]},
    {label:"Workforce",items:[
      {label:"Workforce dashboard",href:"/workforce",icon:Users,permission:"payroll.read"},
      ...[{label:"Employees",path:"employees",icon:Users,permission:"payroll.read"},{label:"Sites",path:"sites",icon:Building2,permission:"labour.read"},{label:"Assignments",path:"assignments",icon:ListChecks,permission:"labour.read"},{label:"Daily attendance",path:"attendance",icon:ClipboardList,permission:"labour.read"},{label:"Timesheets",path:"timesheets",icon:FileText,permission:"labour.read"},{label:"Leave & approvals",path:"leave",icon:ListChecks,permission:"payroll.read"},{label:"Advances",path:"advances",icon:Banknote,permission:"payroll.read"},{label:"Monthly pay inputs",path:"inputs",icon:ClipboardList,permission:"payroll.read"},{label:"Pay runs",path:"payruns",icon:Banknote,permission:"payroll.read"},{label:"Payslips",path:"payslips",icon:FileText,permission:"payroll.read"},{label:"Client billing",path:"billing",icon:ReceiptText,permission:"labour.read"},{label:"Accounts",path:"accounts",icon:BookOpen,permission:"payroll.read"},{label:"Reports",path:"reports",icon:ChartSpline,permission:"payroll.read"},{label:"Settings",path:"settings",icon:Settings,permission:"payroll.read"}].map(({path,...item})=>({...item,href:"/workforce/"+path}))
    ]},
    {label:"Taxation",items:[{label:"GST & taxation",href:"/taxation",icon:ReceiptText,permission:"taxation.read"},{label:"IMS & GSTR-2B",href:"/taxation?tab=ims",icon:ListChecks,permission:"taxation.read"},{label:"GSTR-1 & GSTR-3B",href:"/taxation?tab=gstr3b",icon:FileText,permission:"taxation.read"},{label:"Tax workpapers",href:"/taxation/workpapers",icon:FileText,permission:"taxation.read"}]},
    {
      label: "Overview",
      items: [
        {
          label: "Dashboard",
          href: "/dashboard",
          icon: LayoutDashboard,
        },
      ],
    },

    {
      label: "Inventory",
      items: [
        {label:"Manufacturing",href:"/manufacturing",icon:Boxes,permission:"manufacturing.read"},
        {
          label: "Products",
          href: "/products",
          icon: Package,
          permission: "products.read",
        },
        {
          label: "Warehouses",
          href: "/warehouses",
          icon: Warehouse,
          permission: "warehouses.read",
        },
          {
            label: "Stock",
            href: "/inventory",
            icon: Boxes,
            permission: "inventory.read",
          },
          {
            label: "Stock Movements",
            href: "/stock-movements",
            icon: ArrowDownUp,
            permission: "inventory.read",
          },
          {
            label: "Stock Transfers",
            href: "/stock-transfers",
            icon: Truck,
            permission: "inventory.read",
          },
      ],
    },

    {
      label: "Sales",
      items: [
        {
          label: "Customers",
          href: "/customers",
          icon: Users,
          permission: "customers.read",
        },
        {
          label: "Parties & balances",
          href: "/parties",
          icon: Contact,
          permission: "customers.read",
        },
        {
          label: "Sales Orders",
          href: "/sales-orders",
          icon: ShoppingCart,
          permission: "sales_orders.read",
        },
        {label: "Estimates / Quotations", href: "/quotations", icon: FileText, permission:"invoices.read"},
        {
          label: "Invoices",
          href: "/invoices",
          icon: ReceiptText,
          permission: "invoices.read",
        },
        {
          label: "E-Invoices",
          href: "/e-invoices",
          icon: FileText,
          permission: "invoices.read",
        },
        {
          label: "E-Way Bills",
          href: "/e-way-bills",
          icon: Truck,
          permission: "invoices.read",
        },
        {
          label: "Delivery Challans",
          href: "/delivery-challans",
          icon: Truck,
          permission: "invoices.read",
        },
        {
          label: "Sales Returns",
          href: "/sales-returns",
          icon: Undo2,
          permission: "sales_returns.read",
        },
        {
          label: "Credit Notes",
          href: "/credit-notes",
          icon: FileText,
          permission: "credit_notes.read",
        },
      ],
    },

    {
      label: "Purchasing",
      items: [
        {
          label: "Suppliers",
          href: "/suppliers",
          icon: Truck,
          permission: "suppliers.read",
        },
        {
          label: "Purchase Orders",
          href: "/purchase-orders",
          icon: ClipboardList,
          permission: "purchase_orders.read",
        },
        {
          label: "Goods Receipts",
          href: "/goods-receipts",
          icon: PackageCheck,
          permission:
            "goods_receipts.read",
        },
        {
          label: "Vendor Bills",
          href: "/vendor-bills",
          icon: FileText,
          permission: "bills.read",
        },
        {
          label: "Purchase Returns",
          href: "/purchase-returns",
          icon: Undo2,
          permission: "purchase_returns.read",
        },
        {
          label: "Vendor Debit Notes",
          href: "/vendor-debit-notes",
          icon: FileMinus2,
          permission:
            "vendor_debit_notes.read",
        },
      ],
    },
    {
      label: "Payments",
      items: [
        { label: "Payments", href: "/payments", icon: Wallet, permission: "invoices.read" },
        { label: "Customer Payments", href: "/customer-payments", icon: Banknote, permission: "customer_payments.read" },
        { label: "Receivables", href: "/accounts-receivable", icon: ChartNoAxesCombined, permission: "invoices.read" },
        { label: "Payables", href: "/accounts-payable", icon: CircleDollarSign, permission: "bills.read" },
      ],
    },


      {
        label: "Finance",
        items: [
          {
            label: "Finance overview",
            href: "/financial-dashboard",
            icon: ChartNoAxesCombined,
            permission:
              "accounting_reports.read",
          },
          {
            label: "Profit & loss",
            href: "/profit-and-loss",
            icon: ChartSpline,
            permission: "accounting_reports.read",
          },
          {
            label: "Balance sheet",
            href: "/balance-sheet",
            icon: Scale,
            permission: "accounting_reports.read",
          },
          { label: "Tally sync", href: "/tally", icon: ArrowDownUp, permission: "accounting_reports.read" },
          { label: "Tally day book", href: "/tally?tab=daybook", icon: BookOpen, permission: "accounting_reports.read" },
          {
            label: "Cash Flow",
            href: "/cash-flow",
            icon: ChartSpline,
            permission:
              "bank_transactions.read",
          },
          {
            label: "Finance Audit",
            href: "/finance-audit",
            icon: Activity,
            permission:
              "bank_transactions.read",
          },
          {
            label: "Document Activity",
            href: "/document-logs",
            icon: Activity,
            permission:
              "accounting_audit.read",
          },
          {
            label: "Chart of Accounts",
            href: "/chart-of-accounts",
            icon: ChartNoAxesCombined,
            permission:
              "chart_of_accounts.read",
          },
          {
            label: "Journal Entries",
            href: "/journal-entries",
            icon: ReceiptText,
            permission:
              "journal_entries.read",
          },
          {
            label: "General Ledger",
            href: "/general-ledger",
            icon: BookOpen,
            permission:
              "general_ledger.read",
          },
          {
            label: "Trial Balance",
            href: "/trial-balance",
            icon: Scale,
            permission:
              "trial_balance.read",
          },
          {
            label: "Banking",
            href: "/banking",
            icon: Banknote,
            permission:
              "bank_accounts.read",
          },
        ],
      },

    {
      label: "Administration",
      items: [
        { label: "Reports", href: "/reports", icon: ChartSpline },
        { label: "Export all data", href: "/settings/export", icon: Archive, permission: "organizations.update" },
        {
          label: "Invoice formats & logo",
          href: "/settings/invoices",
          icon: FileText,
          permission: "organizations.update",
        },
        {
          label: "Organization",
          href: "/settings/organization",
          icon: Building2,
          permission: "organizations.update",
        },
        {
          label: "Categories",
          href: "/settings/categories",
          icon: Tags,
          permission: "products.read",
        },
        {
          label: "Users",
          href: "/settings/users",
          icon: UserRoundCog,
          permission: "users.read",
        },
        {
          label: "Roles",
          href: "/settings/roles",
          icon: ShieldCheck,
          permission: "roles.read",
        },
        {
          label: "Permissions",
          href: "/settings/permissions",
          icon: Tags,
          permission: "permissions.read",
        },
        {
          label: "Authentication Audit",
          href: "/settings/audit",
          icon: ShieldCheck,
          permission: "accounting_audit.read",
        },
        {
          label: "Data Migration",
          href: "/data-migration",
          icon: Database,
        },
        {
          label: "Background Jobs",
          href: "/background-jobs",
          icon: ListChecks,
        },
        {
          label: "Settings",
          href: "/settings",
          icon: Settings,
        },
      ],
    },
  ];
export const workforceSections: NavigationSection[] = [{label:'Workforce',items:[
 {label:'Dashboard',href:'/workforce',icon:LayoutDashboard},
 ...([
 ['Employees','employees','payroll.read'],['Client sites','sites','labour.read'],['Assignments','assignments','labour.read'],['Daily attendance','attendance','labour.read'],['Timesheets','timesheets','labour.read'],['Leave & approvals','leave','payroll.read'],['Monthly pay inputs','inputs','payroll.read'],['Pay runs','payruns','payroll.read'],['Payslips','payslips','payroll.read'],['Advances','advances','payroll.read'],['Client billing','billing','labour.read'],['Accounts','accounts','accounting_reports.read'],['Reports','reports','payroll.read'],['Settings','settings','payroll.read']
 ]).map(([label,path,permission])=>({label,href:'/workforce/'+path,permission,icon:path==='settings'?Settings:ClipboardList}))
]}];
