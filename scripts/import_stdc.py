"""Project the STDC first-floor layout into RackCraft's floor data contract."""

import argparse
import json
from pathlib import Path


def import_layout(source: Path, output: Path) -> None:
    layout = json.loads(source.read_text(encoding="utf-8-sig"))
    if (layout["center"]["code"], layout["floor"]["code"], layout["room"]["code"]) != (
        "STDC", "F-1", "MAIN-POD-HALL"
    ):
        raise ValueError("Expected the STDC first-floor Main POD Hall layout")

    fields = (
        "externalCode", "label", "kind", "podCode", "rowCode", "sequence",
        "status", "widthM", "depthM", "heightM", "position", "rotationY",
    )
    objects = [
        {field: item[field] for field in fields}
        for pod in layout["pods"]
        for row in pod["rows"].values()
        for item in row
    ]
    if len({obj["externalCode"] for obj in objects}) != len(objects):
        raise ValueError("Floor layout contains duplicate object identifiers")

    data = {
        "source": "STDC workbook-derived layout",
        "snapshot": True,
        "center": layout["center"],
        "floor": layout["floor"],
        "room": layout["room"],
        "calibration": layout["calibration"],
        "objects": objects,
    }
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
    print(f"Imported {len(objects)} floor objects")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, required=True, help="Path to stdc-layout.json")
    parser.add_argument(
        "--output", type=Path,
        default=Path(__file__).resolve().parents[1] / "data" / "stdc-floor.json",
    )
    args = parser.parse_args()
    import_layout(args.source, args.output)
