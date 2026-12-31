"""GitHub de mentira para la prueba: repositorio privado con releases en memoria."""
import json, os, re, sys
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, HTTPServer
CARPETA = sys.argv[1]
rel, sig = [], [1000]
estado = {"privado": True, "falla_subida": False}
iso = lambda d: d.strftime("%Y-%m-%dT%H:%M:%SZ")

class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def r(self, c, o=None):
        b = b"" if o is None else json.dumps(o).encode()
        self.send_response(c); self.send_header("Content-Length", str(len(b))); self.end_headers(); self.wfile.write(b)
    def cuerpo(self): return self.rfile.read(int(self.headers.get("Content-Length") or 0))
    def ok(self): return self.headers.get("Authorization") == "Bearer token-de-prueba"
    def do_GET(self):
        if self.path == "/_estado": return self.r(200, rel)
        if not self.ok(): return self.r(401, {})
        if "/releases" in self.path: return self.r(200, rel)
        return self.r(200, {"private": estado["privado"]})
    def do_PUT(self):
        d = json.loads(self.cuerpo())
        for i in range(d.pop("viejos", 0)):
            f = datetime.now(timezone.utc) - timedelta(days=8 + 7 * i)
            sig[0] += 1
            rel.append({"id": sig[0], "tag_name": f.strftime("hsa-%Y%m%d-%H%M%S"), "draft": False, "published_at": iso(f), "assets": [{"id": 1}]})
        estado.update(d); self.r(200, estado)
    def do_POST(self):
        if not self.ok(): return self.r(401, {})
        b = self.cuerpo()
        if self.path.startswith("/subir/"):
            if estado["falla_subida"]: return self.r(422, {})
            n = os.path.basename(self.path.split("name=")[1]); open(os.path.join(CARPETA, n), "wb").write(b)
            next(x for x in rel if x["id"] == int(self.path.split("/")[2].split("?")[0]))["assets"].append({"id": 2})
            return self.r(201, {"size": len(b)})
        sig[0] += 1; d = json.loads(b)
        rel.append({"id": sig[0], "tag_name": d["tag_name"], "draft": True, "published_at": None, "assets": [], "upload_url": f"http://{self.headers['Host']}/subir/{sig[0]}{{?name,label}}"})
        self.r(201, rel[-1])
    def do_PATCH(self):
        self.cuerpo(); x = next(x for x in rel if x["id"] == int(self.path.split("/")[-1]))
        x["draft"] = False; x["published_at"] = iso(datetime.now(timezone.utc)); self.r(200, x)
    def do_DELETE(self):
        if "/releases/" in self.path: rel[:] = [x for x in rel if x["id"] != int(self.path.split("/")[-1])]
        self.r(204)
HTTPServer(("0.0.0.0", 8899), H).serve_forever()
