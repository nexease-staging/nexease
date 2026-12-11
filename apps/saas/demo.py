"""Public demo account.

Visitors click "Explore demo account" on the home page and are signed in to one
shared business that is filled with example data (see demo_seed.py). The demo
is view-only: anything that would change data is refused with DEMO_READ_ONLY,
and lookups that cost money (GSTIN lookup) are refused too. Several visitors
can use it at once because demo sessions do not take the single login slot.
"""
import os
from contextlib import contextmanager
from contextvars import ContextVar

from django.conf import settings
from django.views.decorators.http import require_POST

from apps.core.api.decorators import api_rate_limit
from apps.core.services.api_response_service import APIResponseService as R

DEFAULT_EMAIL = "demo@nexease.app"
SAFE_METHODS = {"GET", "HEAD", "OPTIONS"}
# Writes a demo visitor still needs: signing out and the CSRF handshake.
ALLOWED_WRITES = ("/api/v1/auth/logout/", "/api/v1/auth/csrf/", "/api/v1/auth/demo/")
# Reads that call paid outside services.
BLOCKED_READS = ("/api/v1/business/gst-lookup/",)
READ_ONLY_MESSAGE = ("This is the demo account, so changes are not saved. "
                     "Create your free workspace to save your own entries.")

_seeding = ContextVar("nexease_demo_seeding", default=False)


def demo_email():
    value = getattr(settings, "NEXEASE_DEMO_EMAIL", "") or os.environ.get("NEXEASE_DEMO_EMAIL", "")
    return (value or DEFAULT_EMAIL).strip().lower()


def demo_enabled():
    value = getattr(settings, "NEXEASE_DEMO_ENABLED", None)
    if value is None:
        value = os.environ.get("NEXEASE_DEMO_ENABLED", "true")
    return str(value).strip().lower() not in {"0", "false", "no", "off"}


def is_demo_user(user):
    email = (getattr(user, "email", "") or "").strip().lower()
    return bool(email) and email == demo_email()


@contextmanager
def seeding():
    """Lets the seed command write into the demo business."""
    token = _seeding.set(True)
    try:
        yield
    finally:
        _seeding.reset(token)


def refusal(request, path, method):
    """Return the reason a demo request is refused, or None when it may run."""
    if _seeding.get():
        return None
    if method in SAFE_METHODS:
        return "This lookup is turned off in the demo account." if path.startswith(BLOCKED_READS) else None
    if path.startswith(ALLOWED_WRITES):
        return None
    return READ_ONLY_MESSAGE


class DemoReadOnlyMiddleware:
    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        return self.get_response(request)

    def process_view(self, request, view_func, args, kwargs):
        user = getattr(request, "user", None)
        if not user or not getattr(user, "is_authenticated", False) or not is_demo_user(user):
            return None
        message = refusal(request, request.path, request.method.upper())
        if message:
            return R.error(code="DEMO_READ_ONLY", message=message, status=403, request=request)
        return None


@require_POST
@api_rate_limit(scope="auth_demo", limit=20, window_seconds=600)
def demo_login(request):
    from apps.accounts.api.v1.serializers import AccountAPISerializer
    from apps.accounts.models import User
    from apps.accounts.services import AuthenticationService
    from apps.authorization.api_context_service import APIPermissionContextService

    if not demo_enabled():
        return R.not_found(message="The demo account is not available.", request=request)
    user = User.objects(email=demo_email()).first()
    organization = getattr(user, "organization", None) if user else None
    if not user or not user.is_active or not organization or not organization.is_active:
        return R.service_unavailable(message="The demo account is being refreshed. Try again in a minute.", request=request)
    try:
        context = APIPermissionContextService.resolve(request, organization_context={
            "user": user, "organization": organization, "organization_id": str(organization.id)})
    except PermissionError:
        return R.service_unavailable(message="The demo account is being refreshed. Try again in a minute.", request=request)
    AuthenticationService.login(request, user, demo=True)
    data = AccountAPISerializer.serialize_authentication_context(
        user=user, organization=organization, role=context["role"],
        permission_codes=context["permission_codes"], permissions_by_module=context["permissions_by_module"])
    return R.success(data=data, message="Welcome to the NexEase demo.", status=200, request=request)
