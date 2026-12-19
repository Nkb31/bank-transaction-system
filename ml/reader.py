"""CPU-only, extractive Qwen answering. Only allow a choice from the retrieved text."""
from threading import Lock
from pathlib import Path
import numpy as np

directory = Path(__file__).resolve().parent / "qwen"
lock = Lock()


class Reader:
    def __init__(self):
        import onnxruntime as ort
        from tokenizers import Tokenizer

        options = ort.SessionOptions()
        options.intra_op_num_threads = 4
        self.session = ort.InferenceSession(str(directory / "model_q4.onnx"), options,
                                            providers=["CPUExecutionProvider"])
        self.tokenizer = Tokenizer.from_file(str(directory / "tokenizer.json")).compile()
        self.cache = {
            item.name: np.empty((1, item.shape[1], 0, item.shape[3]), dtype=np.float32)
            for item in self.session.get_inputs() if item.name.startswith("past_key_values.")
        }

    def choose(self, question, options, usage):
        # If reversing the choices changes the answer, preserve the whole context.
        first = self._select(question, options, usage)
        second = self._select(question, options[::-1], usage)
        return first if first == second else None

    def _select(self, question, options, usage):
        # Generate one constrained answer label. No untrusted prose can be returned.
        labels = "ABCDEFGHIJKLMNOPQRSTUVWXYZ"[:len(options)]
        choices = "\n".join(f"{label}. {option}" for label, option in zip(labels, options))
        prompt = (
            "<|im_start|>system\nYou are a helpful assistant.<|im_end|>\n"
            "<|im_start|>user\nWhich passage answers the question?\n" + choices +
            "\nQuestion: " + question.replace("<|", "") +
            "\nReply with only the letter.<|im_end|>\n<|im_start|>assistant\n"
        )
        ids = np.array([self.tokenizer.encode(prompt).ids], dtype=np.int64)
        inputs = {**self.cache, "input_ids": ids, "attention_mask": np.ones_like(ids),
                  "position_ids": np.arange(ids.size, dtype=np.int64)[None, :]}
        logits = self.session.run(["logits"], inputs)[0][0, -1]
        usage["inputTokens"] += int(ids.size)
        usage["outputTokens"] += 1
        tokens = [self.tokenizer.token_to_id(label) for label in labels]
        return options[int(np.argmax(logits[tokens]))]


def load_reader():
    if not (directory / "model_q4.onnx").is_file():
        return None
    try:
        return Reader()
    except Exception:
        import logging
        logging.exception("Qwen unavailable, using direct retrieval")
        return None
