"""Static checks for operations files. No cluster or credentials required."""
import ast
import sys
import json
from pathlib import Path
import yaml

ops = Path(__file__).parent
for file in [*ops.rglob("*.y*ml"), ops.parent / "compose.ops.yaml"]:
    for doc in yaml.safe_load_all(file.read_text()):
        assert isinstance(doc, dict), file
resources = list(yaml.safe_load_all((ops / "kubernetes.yaml").read_text()))
deployments = [obj["spec"]["template"] for obj in resources if obj["kind"] == "Deployment"]
assert len(deployments) == 3
if "--schema" in sys.argv:
    import kubernetes_validate
    for resource in resources:
        kubernetes_validate.validate(resource, "1.32.0", strict=True)
for obj in resources:
    if obj["kind"] == "Service":
        spec = obj["spec"]
        pod, = [d for d in deployments if d["metadata"]["labels"] == spec["selector"]]
        assert pod["spec"]["containers"][0]["ports"][0]["containerPort"] == spec["ports"][0]["port"]
assert len(json.loads((ops / "dashboard.json").read_text())["panels"]) == 4
ast.parse((ops / "dags/bts_quality.py").read_text())
print("Operations file checks passed")
