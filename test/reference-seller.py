"""A seller built with the published AWS Python SDK (fiat-extension-for-x402) on FastAPI, for test/reference-seller-py.mjs.
Runs on 127.0.0.1 only, with a throwaway key made at start. Usage: python -I test/reference-seller.py <port>
Prints one line "READY {versions}" on standard output when the server is about to start."""
import json
import sys
from importlib.metadata import version

import uvicorn
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec
from fastapi import FastAPI
from x402 import x402Facilitator, x402ResourceServer
from x402.http.middleware.fastapi import payment_middleware
from x402.http.types import PaymentOption, RouteConfig

from fiat_extension_x402 import (
    AgenticCommerceVerifier,
    JwksSellerKeyResolver,
    LocalQuoteSigner,
    jwks_document,
    register_exact_agentic_commerce_facilitator,
    register_exact_agentic_commerce_server,
)

port = int(sys.argv[1])
origin = f"http://127.0.0.1:{port}"
pem = ec.generate_private_key(ec.SECP384R1()).private_bytes(
    serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()
)
signer = LocalQuoteSigner.from_pem(pem, kid="reference-key-py", service_url=origin)
verifier = AgenticCommerceVerifier(seller_key_resolver=JwksSellerKeyResolver(origin))
facilitator = register_exact_agentic_commerce_facilitator(x402Facilitator(), verifier=verifier)
server = register_exact_agentic_commerce_server(x402ResourceServer(facilitator), signer=signer)

routes = {
    "GET /weather": RouteConfig(
        accepts=PaymentOption(scheme="exact", network="aws:base", pay_to="prod-reference123", price="$0.01"),
        description="Current weather",
    ),
}

app = FastAPI()


@app.get("/weather")
def weather() -> dict[str, object]:
    return {"temperature_f": 58}


# the key set stays outside the paid routes
@app.get("/.well-known/jwks.json")
def jwks() -> dict[str, list[dict[str, object]]]:
    return jwks_document(signer.public_jwk)


app.middleware("http")(payment_middleware(routes, server))

print("READY " + json.dumps({p: version(p) for p in ("fiat-extension-for-x402", "x402", "fastapi", "uvicorn")}), flush=True)
uvicorn.run(app, host="127.0.0.1", port=port, log_level="warning")
