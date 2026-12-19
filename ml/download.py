"""Fetch only the pinned local help model and tokenizer, never account data."""
import hashlib
from pathlib import Path
import urllib.request

directory = Path(__file__).resolve().parent / "qwen"
base = "https://huggingface.co/onnx-community/Qwen2.5-0.5B-Instruct/resolve/22942cb7d7ba4cc81bb4673549ca4d4614469b5e/"
files = {
    "tokenizer.json": (7031673, "d24314ef7f0afd1b678c2e24c767e19f24f86b0e"),
    "onnx/model_q4.onnx": (786156820, "09235a3b1c135cd04ef570e5053b5c079e028078a2cc5f76ba6a251e91bf3296"),
}


def verify(path, size, digest):
    if not path.exists() or path.stat().st_size != size:
        return False
    # Hub metadata uses a Git blob ID for the tokenizer and SHA256 for LFS.
    check = hashlib.sha1(f"blob {size}\0".encode()) if len(digest) == 40 else hashlib.sha256()
    with path.open("rb") as data:
        while block := data.read(1048576):
            check.update(block)
    return check.hexdigest() == digest


if __name__ == "__main__":
    directory.mkdir(exist_ok=True)
    for name, (size, digest) in files.items():
        target = directory / Path(name).name
        if not verify(target, size, digest):
            part = target.with_suffix(".part")
            print("Fetching", name, flush=True)
            urllib.request.urlretrieve(base + name, part)
            if not verify(part, size, digest):
                raise RuntimeError("Unexpected file content for " + name)
            part.replace(target)
        print("Verified", name, flush=True)
