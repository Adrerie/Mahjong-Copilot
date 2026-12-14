#!/usr/bin/env python3
"""Evaluate a local YOLO mahjong detector on one or several real-table photos.

Runs entirely on the development machine. All boxes start UNASSIGNED and unreviewed;
a still photo cannot establish who discarded a tile or when. Requires OpenCV and
either ultralytics (.pt) or onnxruntime (.onnx raw YOLO, 640 square input).
Usage: python scripts/evaluate_real_table.py --images a.jpg b.jpg c.jpg --weights model.pt
"""
from __future__ import annotations

import argparse
import ast
import csv
import json
from collections import Counter
from pathlib import Path

if __package__:
    from .export_android_yolo import AR42, tile_hint
else:
    from export_android_yolo import AR42, tile_hint


def onnx_classes(session, labels):
    shape = session.get_outputs()[0].shape
    if (session.get_inputs()[0].shape != [1, 3, 640, 640] or len(shape) != 3
            or shape[0] != 1 or shape[2] != 8400 or shape[1] not in (41, 46)):
        raise ValueError("Expected 640x640 YOLO with raw output [1, 4+37 or 4+42, 8400]")
    count = shape[1] - 4
    if labels == "ar42":
        if count != len(AR42):
            raise ValueError("--labels ar42 requires 42 classes")
        return dict(enumerate(AR42))
    try:
        names = ast.literal_eval(session.get_modelmeta().custom_metadata_map.get("names", "{}"))
        if isinstance(names, list):
            names = dict(enumerate(names))
        if isinstance(names, dict):
            return {int(k): str(v) for k, v in names.items()}
    except (ValueError, SyntaxError, TypeError):
        pass
    return {}


def predict_onnx(session, image, classes, conf, iou):
    import cv2
    import numpy as np

    photo = cv2.imread(str(image))
    if photo is None:
        raise ValueError(f"Could not read {image}")
    height, width = photo.shape[:2]
    scale = 640 / max(height, width)
    w, h = max(1, round(width * scale)), max(1, round(height * scale))
    left, top = (640 - w) // 2, (640 - h) // 2
    padded = np.full((640, 640, 3), 114, dtype=np.uint8)
    padded[top:top+h, left:left+w] = cv2.resize(photo, (w, h))
    blob = cv2.dnn.blobFromImage(padded, 1 / 255, swapRB=True)
    rows = session.run(None, {session.get_inputs()[0].name: blob})[0][0].T
    scores = rows[:, 4:].max(axis=1)
    indices = np.flatnonzero(scores > conf)
    ids = rows[indices, 4:].argmax(axis=1)
    boxes = rows[indices, :4].copy()
    boxes[:, :2] -= boxes[:, 2:] / 2  # center xywh -> top-left xywh
    scores = scores[indices]
    keep = []
    for class_id in np.unique(ids):
        group = np.flatnonzero(ids == class_id)
        picked = cv2.dnn.NMSBoxes(boxes[group].tolist(), scores[group].tolist(), conf, iou)
        keep.extend(group[np.asarray(picked, dtype=int).ravel()])

    detections = []
    for k in sorted(keep, key=lambda j: -scores[j]):
        x, y, bw, bh = boxes[k]
        xyxy = (np.array([x, y, x + bw, y + bh]) - [left, top, left, top]) / scale
        xyxy = np.clip(xyxy, 0, [width, height, width, height])
        if xyxy[2] <= xyxy[0] or xyxy[3] <= xyxy[1]:
            continue
        class_id, score = int(ids[k]), float(scores[k])
        detections.append((class_id, xyxy, score))
        x1, y1, x2, y2 = map(round, xyxy)
        cv2.rectangle(photo, (x1, y1), (x2, y2), (60, 220, 60), 2)
        label = f"{classes.get(class_id, class_id)} {score:.2f}"
        for color, thickness in [((0, 0, 0), 3), ((255, 255, 255), 1)]:
            cv2.putText(photo, label, (x1, max(15, y1 - 3)), cv2.FONT_HERSHEY_SIMPLEX,
                        0.5, color, thickness, cv2.LINE_AA)
    return detections, photo


def run() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--images", "--image", type=Path, nargs="+",
                       help="One or more local photographs, e.g. all three test photos")
    group.add_argument("--image-dir", type=Path,
                       help="Directory of .png/.jpg/.jpeg/.webp photographs")
    parser.add_argument("--weights", type=Path, required=True, help="Local YOLO .pt or .onnx weights")
    parser.add_argument("--labels", choices=["ar42"], help="Explicit AR Mahjong 42-class ONNX order")
    parser.add_argument("--out", type=Path, default=Path("real-table-eval"))
    parser.add_argument("--conf", type=float, default=0.22)
    parser.add_argument("--imgsz", type=int, default=640)
    # 实拍评估中 0.45 会抑制相邻牌；使用 0.7，重复框交由人工复核。
    parser.add_argument("--iou", type=float, default=0.7)
    args = parser.parse_args()

    if not args.weights.is_file():
        parser.error("--weights must be an existing local file")
    if not 0 < args.conf <= 1 or not 0 < args.iou <= 1 or args.imgsz < 320:
        parser.error("--conf and --iou must be within (0,1] and --imgsz at least 320")
    if args.image_dir:
        if not args.image_dir.is_dir():
            parser.error("--image-dir must be an existing directory")
        images = sorted(p for p in args.image_dir.iterdir()
                        if p.is_file() and p.suffix.lower() in {".jpg", ".jpeg", ".png", ".webp"})
    else:
        images = args.images
    if not images or any(not p.is_file() for p in images):
        parser.error("Supply at least one existing image file")

    # Repeated sweeps must not silently destroy manually reviewed reference data.
    if args.out.exists() and (
        (args.out / "review.csv").exists() or (args.out / "summary.json").exists()
        or next(args.out.glob("*/detections.json"), None) is not None
    ):
        parser.error(f"Output already contains evaluation results: {args.out}. Use a new --out directory.")

    import cv2

    settings = {"imgsz": args.imgsz, "conf": args.conf, "iou": args.iou, "device": "cpu"}
    onnx = args.weights.suffix.lower() == ".onnx"
    if onnx:
        import onnxruntime as ort
        if args.imgsz != 640:
            parser.error("ONNX evaluation requires --imgsz 640")
        model = ort.InferenceSession(str(args.weights), providers=["CPUExecutionProvider"])
        try:
            model_classes = onnx_classes(model, args.labels)
        except ValueError as error:
            parser.error(str(error))
        settings["labels"] = args.labels or "metadata"
    else:
        if args.labels:
            parser.error("--labels ar42 is for ONNX models only")
        from ultralytics import YOLO
        model = YOLO(str(args.weights))
        model_classes = {int(k): str(v) for k, v in model.names.items()}
    args.out.mkdir(parents=True, exist_ok=True)
    reports = []
    review_rows = []
    for index, image in enumerate(images, start=1):
        safe_stem = "".join(c if c.isalnum() or c in "-_" else "_" for c in image.stem)[:55] or "photo"
        # Numbering guarantees unique result directories even for colliding image stems.
        name = f"{index:03d}_{safe_stem}"
        target = args.out / name
        target.mkdir(parents=True, exist_ok=True)

        if onnx:
            boxes, annotated = predict_onnx(model, image, model_classes, args.conf, args.iou)
        else:
            result = model.predict(source=str(image), imgsz=args.imgsz,
                                   conf=args.conf, iou=args.iou, verbose=False, device="cpu")[0]
            boxes = [(int(box.cls.item()), box.xyxy[0].tolist(), box.conf.item())
                     for box in result.boxes or []]
            annotated = result.plot()
        candidates = []
        for tile_index, (class_id, xyxy, confidence) in enumerate(boxes):
            raw = model_classes.get(class_id, f"unknown_class_{class_id}")
            candidates.append({
                "id": tile_index,
                "box_xyxy": [round(float(v), 2) for v in xyxy],
                "detector_label": raw,
                "mcr_tile_hint": tile_hint(raw, args.labels),
                "confidence": round(float(confidence), 4),
                "region": "unassigned",
                "reviewed": False,
            })
        report = {
            "source_image": str(image),
            "weights": str(args.weights),
            "inference": settings,
            "photo_width": int(annotated.shape[1]),
            "photo_height": int(annotated.shape[0]),
            "model_classes": model_classes,
            "candidate_count": len(candidates),
            "note": "Unreviewed object detection only; no owner, chronological river, hidden tiles or accuracy claims.",
            "candidates": candidates,
        }
        (target / "detections.json").write_text(json.dumps(report, indent=2, ensure_ascii=False),
                                                 encoding="utf-8")
        if not cv2.imwrite(str(target / "detections.jpg"), annotated):
            raise RuntimeError(f"Could not write annotated image: {target / 'detections.jpg'}")
        reports.append({
            "image": str(image),
            "result_dir": str(target),
            "candidate_count": len(candidates),
            "detector_label_counts": dict(sorted(Counter(c["detector_label"] for c in candidates).items())),
        })
        review_rows.append({"image": str(image), "detected": len(candidates),
                            "correct_boxes_and_labels": "", "wrong_boxes_or_labels": "",
                            "missed_visible_tiles": "", "notes": ""})
        print(f"[{index}/{len(images)}] {image.name}: {len(candidates)} unreviewed candidates -> {target}")

    (args.out / "summary.json").write_text(
        json.dumps({"number_of_images": len(reports), "model_classes": model_classes,
                    "inference": settings,
                    "images": reports,
                    "note": "Detection counts are not accuracy. Fill review.csv after inspecting each source and overlay."},
                   indent=2, ensure_ascii=False), encoding="utf-8")
    with (args.out / "review.csv").open("w", encoding="utf-8-sig", newline="") as file:
        writer = csv.DictWriter(file, fieldnames=review_rows[0].keys())
        writer.writeheader()
        writer.writerows(review_rows)
    print("Review each detections.jpg against its source. Fill review.csv manually; no scores are invented.")


if __name__ == "__main__":
    run()
