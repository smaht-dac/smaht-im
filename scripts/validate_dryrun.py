#!/usr/bin/env python
"""
validate_dryrun.py <folder_path> [--skip-links]

The real, full validation: boots smaht-portal's Pyramid app in-process
against a real (already-running) Postgres, and runs every record in
<folder_path>'s *.json files through snovault's actual loader in
validate_only mode (load_all_gen(..., validate_only=True,
continue_on_exception=True)) - the same server-side JSON-schema +
custom-keyword (linkTo, permission, ...) validators the real loader uses,
every request made with check_only=true so nothing is persisted. This is
the only check that catches broken links (linkTo referential integrity) -
see validate_schema.py for the fast, DB-free structural-only check that
runs automatically.

Does a cheap Postgres-reachability preflight BEFORE booting the app at
all (resolves development.ini's sqlalchemy.url and attempts a raw
connect, confirmed to fail near-instantly when unreachable rather than
hanging). Separately, booting the app itself (get_app/configure_dbsession)
can ALSO fail for a reason that has nothing to do with the data being
checked - confirmed empirically: smaht-portal's own __init__.py pulls
"ecosystem" configuration via dcicutils' env_utils, which (outside a
shell that already has GLOBAL_ENV_BUCKET and real AWS access configured,
the same prerequisite `make deploy1` itself has) raises deep inside
PasteDeploy with no relation to the folder being validated at all. Both
of these - DB unreachable, or the app failing to boot for any reason -
are reported as status "unavailable", distinct from "error" (which is
reserved for the app booting fine and then genuinely finding bad data).

Must be run with CWD set to the smaht-portal checkout root and with the
same environment (AWS/GLOBAL_ENV_BUCKET included) the user's own
`make deploy1` already runs with - core.js spawns this inheriting
process.env for exactly that reason.

Prints one line per item exactly as snovault's loader yields it
(CHECK:/ERROR:/SKIP:/etc.), then a final "RESULT:{json}" line:
{"status": "ok"|"error"|"unavailable", "errors": [...],
"unavailableReason": "..."}. Exits non-zero only on a genuine script
failure that happens before the result line can even be printed.
"""
import json
import sys

MAX_ERRORS = 50
CONFIG_URI = "development.ini"
# development.ini defines [app:app] wrapped by [composite:main]; omitting
# app_name resolves PasteDeploy's "main" default, which lands on the
# composite and doesn't surface the wrapped app's own settings (confirmed:
# sqlalchemy.url comes back None that way) - "app" is the real app name.
APP_NAME = "app"


def emit_result(status, errors=None, unavailable_reason=None):
    print("RESULT:" + json.dumps({
        "status": status,
        "errors": errors or [],
        "unavailableReason": unavailable_reason,
    }))


def preflight_postgres():
    """Resolve the real DB url and try a raw connection, with no app boot
    and no ORM session - so an unreachable Postgres is reported cleanly as
    'unavailable' rather than surfacing as some deep, confusing failure
    partway through booting the app or the loader."""
    from pyramid.paster import get_appsettings
    import sqlalchemy

    settings = get_appsettings(CONFIG_URI, APP_NAME)
    db_url = settings.get("sqlalchemy.url")
    engine = sqlalchemy.create_engine(db_url)
    conn = engine.connect()
    conn.close()
    engine.dispose()


def main():
    args = sys.argv[1:]
    skip_links = "--skip-links" in args
    positional = [a for a in args if not a.startswith("--")]
    if len(positional) != 1:
        emit_result("error", [{"message": "usage: validate_dryrun.py <folder_path> [--skip-links]"}])
        sys.exit(2)
    folder_path = positional[0]

    try:
        preflight_postgres()
    except Exception as e:
        emit_result("unavailable", unavailable_reason=f"Postgres not reachable: {e}")
        return

    # Booting the app is kept in its own try/except, separate from the
    # actual validation loop below - a failure here means "couldn't even
    # get to the point of checking your data" (infra/config, same bucket
    # as Postgres being down), not "your data failed validation".
    try:
        from pyramid.paster import get_app
        from snovault import configure_dbsession
        from webtest import TestApp

        app = get_app(CONFIG_URI, APP_NAME)
        configure_dbsession(app)
        testapp = TestApp(app, {"HTTP_ACCEPT": "application/json", "REMOTE_USER": "TEST"})
    except Exception as e:
        emit_result("unavailable", unavailable_reason=f"Could not boot the portal app: {e}")
        return

    try:
        from snovault.loadxl import load_all_gen

        errors = []
        for line in load_all_gen(
            testapp,
            folder_path,
            None,  # docsdir - no document attachments to resolve for a dry run
            validate_only=True,
            skip_links=skip_links,
            continue_on_exception=True,
        ):
            text = line.decode() if isinstance(line, bytes) else str(line)
            print(text)
            if text.startswith("ERROR:") and len(errors) < MAX_ERRORS:
                errors.append({"message": text[len("ERROR:"):].strip()})

        emit_result("error" if errors else "ok", errors)
    except Exception as e:
        emit_result("error", [{"message": f"validation crashed: {e}"}])


if __name__ == "__main__":
    main()
