#!/usr/bin/env python
"""
export_schemas.py <output_path>

Resolves every type's merged JSON schema (mixins/$ref included) via
snovault's own schema loader and dumps them to one JSON file, keyed by
type name (e.g. "donor"). Slow (~2-3s, dominated by `import encoded`) -
run rarely, only when the portal's git version changes (see
getPortalVersion/ensureSchemaCache in core.js). Must be run with CWD set
to the smaht-portal checkout root so `encoded` is importable.

validate_schema.py (the fast, frequent path) deliberately never imports
encoded/snovault at all - this script's whole job is to pay that import
cost once and cache the result for it to reuse.
"""
import json
import os
import sys


def main():
    if len(sys.argv) != 2:
        print("usage: export_schemas.py <output_path>", file=sys.stderr)
        sys.exit(2)
    output_path = sys.argv[1]

    import encoded  # noqa: F401 - registers the project so load_schema can resolve "encoded:schemas/..."
    from snovault.schema_utils import load_schema

    schema_dir = os.path.join(os.path.dirname(encoded.__file__), "schemas")
    schemas = {}
    for filename in sorted(os.listdir(schema_dir)):
        if not filename.endswith(".json"):
            continue
        type_name = filename[: -len(".json")]
        try:
            schemas[type_name] = load_schema(f"encoded:schemas/{filename}")
        except Exception as e:
            print(f"warning: could not load schema for '{type_name}': {e}", file=sys.stderr)

    os.makedirs(os.path.dirname(output_path), exist_ok=True)
    tmp_path = output_path + ".tmp"
    with open(tmp_path, "w") as f:
        json.dump(schemas, f)
    os.replace(tmp_path, output_path)


if __name__ == "__main__":
    main()
