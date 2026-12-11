from django.core.management.base import BaseCommand, CommandError

from apps.saas.demo import demo_email
from apps.saas.demo_seed import DemoSeedError, build, purge


class Command(BaseCommand):
    help = ("Build (or rebuild) the public demo business opened by 'Explore demo account'. "
            "Rebuilding deletes only the previous demo business. Run it again every month or so to keep the dates fresh.")

    def add_arguments(self, parser):
        parser.add_argument("--remove", action="store_true", help="Delete the demo business without building a new one.")

    def handle(self, *args, **options):
        try:
            purge(self.stdout)
            if options["remove"]:
                self.stdout.write("The demo business has been removed.")
                return
            result = build(self.stdout)
        except DemoSeedError as exc:
            raise CommandError(str(exc)) from exc
        self.stdout.write(self.style.SUCCESS(f"Demo account ready for {demo_email()} ({result['organization'].name})."))
