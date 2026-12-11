"""Draait vectors/gap-vectors.json tegen het Python-pakket fiat-extension-for-x402 van AWS (module fiat_extension_x402) en vergelijkt met de verwachting.
Gebruik: python test/gaps_py.py   (in een apart venv met fiat-extension-for-x402 en freezegun; deze map importeert niets van ons)"""
import json, os, sys
from datetime import datetime, timezone
import httpx
from freezegun import freeze_time
from fiat_extension_x402 import AgenticCommerceVerifier, StaticSellerKeyResolver, verify_dpop_proof

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
vec = json.load(open(os.path.join(ROOT, "vectors", "gap-vectors.json"), encoding="utf-8"))
jwks = vec["keys"]["serviceJwks"]


def mock_client():
    return httpx.Client(transport=httpx.MockTransport(lambda req: httpx.Response(200, json=jwks, headers={"content-type": "application/json"})))


def klasse_v(r):
    return "GOED" if r.is_valid else "AF:" + str(r.invalid_reason)


def utc(ts):
    return datetime.fromtimestamp(ts, tz=timezone.utc)


rijen = []
for c in vec["verifier"]:
    want = "GOED" if c["expected"]["isValid"] else "AF:" + c["expected"]["invalidReason"]
    try:
        v = AgenticCommerceVerifier(seller_key_resolver=StaticSellerKeyResolver(vec["keys"]["sellerPublicJwk"]),
                                    payment_token_jwks_url="https://payments.example.com", payment_token_issuer=vec["paymentTokenIssuer"])
        v._http = mock_client()
        with freeze_time(utc(c["now"])):
            got = klasse_v(v.verify(c["token"], c["requirements"]))
    except Exception as e:
        got = "FOUT:" + type(e).__name__ + ":" + str(e)[:50]
    rijen.append((c["id"], "verifier", want, got, c["name"], c["ground"]))
for c in vec["dpop"]:
    want = "FOUT" if c["expected"].get("error") else "GOED"
    o = c["options"]
    try:
        with freeze_time(utc(c["now"])):
            verify_dpop_proof(c["proof"], {"htm": o["htm"], "htu": o["htu"], "access_token": o.get("accessToken"), "max_age": o.get("maxAge", 60)})
        got = "GOED"
    except Exception:
        got = "FOUT"
    rijen.append((c["id"], "dpop", want, got, c["name"], c["ground"]))
verschil = 0
for id_, soort, want, got, naam, ground in rijen:
    ok = got == want
    verschil += 0 if ok else 1
    print(("AGREE    " if ok else "PY-DIFF  ") + f"{id_} {soort:8} verwacht {want:18} Python {got:18} | {naam} [{ground}]")
if "--json" in sys.argv:  # meting voor de tracker
    import importlib.metadata as md
    uit = sys.argv[sys.argv.index("--json") + 1]
    json.dump({"sdk": "fiat-extension-for-x402", "version": md.version("fiat-extension-for-x402"), "total": len(rijen), "agree": sum(1 for r in rijen if r[2] == r[3]),
               "differs": [f"{r[0]} {r[4]}" for r in rijen if r[2] != r[3]]}, open(uit, "w", encoding="utf-8"), indent=1)
print(f"\nRESULTAAT Python: {len(rijen)} gevallen | afwijkend van de verwachting: {verschil}")
sys.exit(1 if verschil else 0)
