"""「古い映像の質感」の点数を CLIP のゼロショットで出す常駐プロセス。

標準入力から 1 行 1 JSON の要求 {"id": "...", "images": ["<png>", ...]} を読み、
標準出力に 1 行 1 JSON {"id": "...", "score": 0.00123} (失敗は {"id": "...", "error": "..."}) を返す。
起動して準備ができたら {"ready": true, ...} を 1 行出す。

方法 (2026-12-05 の検証、判断済みの 44 本で AUC 0.915。研究の置き場 %LOCALAPPDATA%\\javholic\\research\\clip):
CLIP ViT-L-14 (OpenAI の重み、open_clip)。動画の静止画の黒帯を除き、標準の前処理 (短辺 224 + 中央の正方形)
で埋め込みを作って平均し、6 組の文 (古い映像 / 新しい映像) との類似度の差を点数にする。大きいほど古い映像らしい。
学習はしない。ライセンス: open_clip のコード MIT、OpenAI CLIP の重み MIT。
"""
from __future__ import annotations

import json
import sys

import numpy as np
import open_clip
import torch
from PIL import Image

MODEL = "ViT-L-14"
PRETRAINED = "openai"
# 結果を見る前に決めた 6 組 (変えると点数の目盛りが変わり、しきい値を決め直す必要がある)
PROMPTS: dict[str, tuple[list[str], list[str]]] = {
    "Z1_vhs": (["a frame from an old VHS tape", "an old VHS video"],
               ["a frame from a modern digital HD video", "a modern digital HD video"]),
    "Z2_era": (["a still from a 1990s standard definition video"],
               ["a still from a 2020s high definition video"]),
    "Z3_analog": (["analog video with tape noise and color bleeding"],
                  ["clean digital video with crisp detail"]),
    "Z4_quality": (["a low quality, blurry, grainy video frame"],
                   ["a high quality, sharp, clean video frame"]),
    "Z5_year": (["a photo taken in the 1990s"], ["a photo taken in the 2020s"]),
    "Z6_retro": (["retro footage with a dated look"], ["contemporary footage with a modern look"]),
}
BLACK_LUMA = 24  # 全枚でこの平均の明るさに届かない行・列は黒帯とみなす


def black_bar_crop(frames: list[np.ndarray]) -> tuple[int, int, int, int]:
    luma = np.stack([f.mean(axis=2) for f in frames])
    row_max = luma.mean(axis=2).max(axis=0)
    col_max = luma.mean(axis=1).max(axis=0)
    rows = np.where(row_max >= BLACK_LUMA)[0]
    cols = np.where(col_max >= BLACK_LUMA)[0]
    h, w = luma.shape[1:]
    if len(rows) < h * 0.3 or len(cols) < w * 0.3:
        return 0, h, 0, w  # 暗い場面で誤って大きく削らない
    m = 2
    return int(rows[0] + m), int(rows[-1] + 1 - m), int(cols[0] + m), int(cols[-1] + 1 - m)


def main() -> None:
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    model, _, preprocess = open_clip.create_model_and_transforms(MODEL, pretrained=PRETRAINED)
    model = model.to(device).eval()
    if device.type == "cuda":
        model = model.half()
    tok = open_clip.get_tokenizer(MODEL)
    bad = [t for b, _ in PROMPTS.values() for t in b]
    good = [t for _, g in PROMPTS.values() for t in g]
    with torch.no_grad():
        te = torch.nn.functional.normalize(model.encode_text(tok(bad + good).to(device)).float(), dim=-1).cpu().numpy()
    tb, tg = te[: len(bad)], te[len(bad):]
    print(json.dumps({"ready": True, "device": device.type, "model": f"{MODEL}/{PRETRAINED}"}), flush=True)

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        req_id = None
        try:
            req = json.loads(line)
            req_id = req["id"]
            frames = [np.asarray(Image.open(p).convert("RGB")) for p in req["images"]]
            if not frames:
                raise ValueError("画像がありません")
            y0, y1, x0, x1 = black_bar_crop(frames)
            batch = torch.stack([preprocess(Image.fromarray(f[y0:y1, x0:x1])) for f in frames]).to(device)
            if device.type == "cuda":
                batch = batch.half()
            with torch.no_grad():
                e = torch.nn.functional.normalize(model.encode_image(batch).float(), dim=-1).cpu().numpy()
            v = e.mean(axis=0)
            v /= np.linalg.norm(v)
            score = float((tb @ v).mean() - (tg @ v).mean())
            print(json.dumps({"id": req_id, "score": round(score, 5)}), flush=True)
        except Exception as ex:  # 1 本の失敗で常駐を止めない
            print(json.dumps({"id": req_id, "error": str(ex)[:300]}, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()
