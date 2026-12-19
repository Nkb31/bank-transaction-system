"""Capture only static inference operation names and trace context."""
import os


def configure(app):
    if not os.getenv("OTEL_EXPORTER_OTLP_ENDPOINT"):
        return
    from opentelemetry import trace
    from opentelemetry.trace.propagation.tracecontext import TraceContextTextMapPropagator
    from opentelemetry.sdk.trace import TracerProvider
    from opentelemetry.sdk.trace.export import BatchSpanProcessor
    from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter

    provider = TracerProvider()
    provider.add_span_processor(BatchSpanProcessor(OTLPSpanExporter()))
    tracer = provider.get_tracer("bts.ml")

    @app.middleware("http")
    async def observe(request, call_next):
        path = request.url.path
        if path not in {"/health", "/network", "/ask", "/lab", "/activity", "/spending", "/preview"}:
            return await call_next(request)
        parent = TraceContextTextMapPropagator().extract(request.headers)
        with tracer.start_as_current_span("serve" + path, context=parent, kind=trace.SpanKind.SERVER,
                                          record_exception=False, set_status_on_exception=False) as span:
            try:
                response = await call_next(request)
            except Exception:
                span.set_status(trace.StatusCode.ERROR)
                raise
            if response.status_code >= 500:
                span.set_status(trace.StatusCode.ERROR)
            return response
