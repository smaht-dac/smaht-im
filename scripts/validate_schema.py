#!/usr/bin/env python
"""
validate_schema.py <folder_path> <schema_cache_path>

Fast, dependency-free structural check: validates every record in every
*.json file under <folder_path> against the matching cached schema (built
by export_schemas.py), using plain jsonschema - no DB, no live Pyramid app,
no import of encoded/snovault at all (that's the whole point: this has to
stay well under a second, since it runs automatically on every folder, on
every edit).

Deliberately does NOT check linkTo referential integrity, permissions, or
calculated properties - those need a live request context. Plain
jsonschema silently ignores those custom keyword names (confirmed
empirically against this project's installed jsonschema/snovault), which
is exactly the "structural only" behavior wanted here. See
validate_dryrun.py for the real, DB-backed check that does cover linkTo.

Prints one JSON object to stdout: {"ok": bool, "errors": [{"type", "uuid",
"message"}, ...]} (capped at MAX_ERRORS). Exits non-zero only on a genuine
script failure (bad args, unreadable cache) - never for validation
failures found, which are reported in the JSON body with ok: false.
"""
import json
import os
import sys

# jsonschema's _format.py unconditionally tries to import rfc3987_syntax at
# import time, for the "iri"/"iri-reference" formats; stubbing it out here
# (confirmed safe - jsonschema already try/excepts this import itself)
# drops `import jsonschema`'s own cost from ~0.65s to ~0.09s, which matters
# a lot given this script needs to run automatically on every folder.
sys.modules["rfc3987_syntax"] = None
sys.modules["rfc3987"] = None

import jsonschema  # noqa: E402

MAX_ERRORS = 50


def validate_folder(folder_path, schemas):
    errors = []
    # A fresh FormatChecker, NOT snovault's shared one - snovault's shared
    # instance registers a custom "accession" format checker that calls
    # get_current_request(), which is None outside a live request and
    # crashes. Plain jsonschema's built-in formats (date, email, uuid, ...)
    # are a fine substitute; only the "accession" ID-shape cosmetic check
    # is lost.
    format_checker = jsonschema.FormatChecker()

    for filename in sorted(os.listdir(folder_path)):
        if not filename.endswith(".json"):
            continue
        type_name = filename[: -len(".json")]
        schema = schemas.get(type_name)
        if schema is None:
            continue  # no matching schema cached - not this script's problem to flag

        try:
            with open(os.path.join(folder_path, filename)) as f:
                records = json.load(f)
        except Exception as e:
            errors.append({"type": type_name, "uuid": None, "message": f"could not read/parse file: {e}"})
            continue

        validator = jsonschema.Draft202012Validator(schema, format_checker=format_checker)
        for record in records if isinstance(records, list) else []:
            uuid = record.get("uuid") if isinstance(record, dict) else None
            for err in validator.iter_errors(record):
                errors.append({"type": type_name, "uuid": uuid, "message": err.message})
                if len(errors) >= MAX_ERRORS:
                    return errors
    return errors


def main():
    if len(sys.argv) != 3:
        print(json.dumps({"ok": False, "errors": [{"message": "usage: validate_schema.py <folder_path> <schema_cache_path>"}]}))
        sys.exit(2)
    folder_path, cache_path = sys.argv[1], sys.argv[2]

    with open(cache_path) as f:
        schemas = json.load(f)

    errors = validate_folder(folder_path, schemas)
    print(json.dumps({"ok": len(errors) == 0, "errors": errors}))


if __name__ == "__main__":
    main()
