#!/usr/bin/env python3
"""Place an existing Mahjong-YOLO ONNX (or convert a .pt) into Android APK assets.

No training and no model download. The JSON maps detector output indices to tile names.
"""
from __future__ import annotations

import argparse
import ast
import json
import re
import shutil
from pathlib import Path


# AR42 stores numeric class IDs in ONNX. Keep the upstream order, including the
# eight flower / season slots. Only standard tiles can enter the rules engine.
AR42 = """1B 1C 1D 1F 1S 2B 2C 2D 2F 2S 3B 3C 3D 3F 3S 4B 4C 4D 4F 4S
5B 5C 5D 6B 6C 6D 7B 7C 7D 8B 8C 8D 9B 9C 9D EW GD NW RD SW WD WW""".split()


def tile_hint(label, labels):
    if labels == "ar42":
        if re.fullmatch("[1-9][BCD]", label):
            return label[0] + {"B": "s", "C": "m", "D": "p"}[label[1]]
        return {"EW": "1z", "GD": "6z", "NW": "4z", "RD": "7z",
                "SW": "2z", "WD": "5z", "WW": "3z"}.get(label)
    # Preserve unknowns, flowers and red fives for review without guessing a tile.
    return label if re.fullmatch("[1-9][mps]|[1-7]z", label) else None


def run() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--weights", type=Path, help="Existing local Ultralytics .pt")
    source.add_argument("--onnx", type=Path, help="Existing local ONNX exported by Ultralytics")
    parser.add_argument("--labels", choices=["ar42"], help="Use AR Mahjong's explicit 42-class ONNX order")
    parser.add_argument("--out-dir", type=Path, help="Default: main assets, or debug assets with --labels ar42")
    args = parser.parse_args()

    if args.labels and not args.onnx:
        parser.error("--labels ar42 is for ONNX models only")
    if not args.out_dir:
        args.out_dir = Path("android/app/src") / ("debug" if args.labels else "main") / "assets"

    import onnx

    if args.weights:
        if not args.weights.is_file():
            parser.error("Local .pt file does not exist")
        from ultralytics import YOLO
        model = YOLO(str(args.weights))
        labels = model.names
        classes = [str(labels[i]) for i in range(len(labels))]
        exported = Path(model.export(format="onnx", imgsz=640, batch=1, dynamic=False,
                                     simplify=False, opset=17, nms=False, device="cpu"))
    else:
        exported = args.onnx
        if not exported.is_file():
            parser.error("Local .onnx file does not exist")
        classes = []

    graph = onnx.load(str(exported))
    if args.labels == "ar42":
        shape = [dim.dim_value for dim in graph.graph.output[0].type.tensor_type.shape.dim]
        if shape not in ([1, 46, 8400], [1, 8400, 46]):
            parser.error("Expected a raw AR42 detector with 4+42 channels and 8400 anchors")
        classes = [tile_hint(label, args.labels) or label for label in AR42]
    elif not args.weights:
        metadata = {entry.key: entry.value for entry in graph.metadata_props}
        encoded_names = metadata.get("names")
        if not encoded_names:
            parser.error("ONNX lacks Ultralytics class names; use --weights to export instead")
        names = ast.literal_eval(encoded_names)
        if isinstance(names, dict):
            classes = [str(names[i] if i in names else names[str(i)]) for i in range(len(names))]
        else:
            classes = [str(name) for name in names]

    if not args.labels and (len(classes) != 37 or len(set(classes)) != 37):
        parser.error(f"Expected 37 tile labels; found {len(classes)}")
    args.out_dir.mkdir(parents=True, exist_ok=True)
    destination = args.out_dir / "mahjong_detector.onnx"
    if exported.resolve() != destination.resolve():
        shutil.copyfile(exported, destination)
    (args.out_dir / "mahjong_detector.json").write_text(
        json.dumps({"classes": classes}, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    if args.labels == "ar42":
        notices = Path(__file__).resolve().parents[1] / "THIRD_PARTY_NOTICES.md"
        shutil.copyfile(notices, args.out_dir / "third_party_notices.md")
    print(f"Android ONNX: {destination}; classes: {len(classes)}")
    print("Next: npm run build; npx cap sync android; cd android; ./gradlew assembleDebug")


if __name__ == "__main__":
    run()
