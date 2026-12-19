"""Receive OTLP/HTTP on an ephemeral loopback port during the disposable browser run."""
from http.server import HTTPServer, BaseHTTPRequestHandler
from threading import Thread
from opentelemetry.proto.collector.trace.v1.trace_service_pb2 import ExportTraceServiceRequest
import os
import json
from types import SimpleNamespace
import subprocess

spans = []


class Collector(BaseHTTPRequestHandler):
    def do_POST(self):
        if self.headers.get("Transfer-Encoding") == "chunked":
            body = bytearray()
            while size := int(self.rfile.readline(), 16):
                body.extend(self.rfile.read(size))
                self.rfile.readline()
            self.rfile.readline()
        else:
            body = self.rfile.read(int(self.headers["content-length"]))
        is_json = self.headers.get_content_type() == "application/json"
        if is_json:
            for resource in json.loads(body)["resourceSpans"]:
                for scope in resource["scopeSpans"]:
                    for s in scope["spans"]:
                        spans.append(SimpleNamespace(name=s["name"], span_id=bytes.fromhex(s["spanId"]),
                            trace_id=bytes.fromhex(s["traceId"]), parent_span_id=bytes.fromhex(s.get("parentSpanId") or "")))
        else:
            for resource in ExportTraceServiceRequest.FromString(body).resource_spans:
                for scope in resource.scope_spans:
                    spans.extend(scope.spans)
        self.send_response(200)
        self.send_header("Content-Type", self.headers.get_content_type())
        self.end_headers()
        if is_json:
            self.wfile.write(b"{}")


with HTTPServer(("127.0.0.1", 0), Collector) as server:
    Thread(target=server.serve_forever, daemon=True).start()
    env = dict(os.environ, OTEL_EXPORTER_OTLP_ENDPOINT=f"http://127.0.0.1:{server.server_port}",
               OTEL_BSP_SCHEDULE_DELAY="200")
    subprocess.run(["node", "scripts/demo.js", "--test"], check=True, env=env)
    server.shutdown()
    by_id = {s.span_id: s for s in spans}
    for span in spans:
        if span.name != "serve/health":
            continue
        parent = by_id.get(span.parent_span_id)
        root = by_id.get(parent.parent_span_id) if parent else None
        if (root and root.name == "api.reviews" and parent.name == "ml.health"
                and span.trace_id == parent.trace_id == root.trace_id):
            print("PASS linked API, inference client and FastAPI server spans")
            break
    else:
        raise RuntimeError("Missing distributed trace")
