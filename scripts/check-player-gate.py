"""Isolated admission experiment. No game, launcher, real accounts or external connections.

Requires Python >=3.11, cryptography and websockets 16. Both private keys and
the simulated approval list belong solely to this process. Only the temporary
TLS fixture touches disk. This is a test, not a deployable relay or enrollment API.
"""

import asyncio
from datetime import datetime, timedelta, timezone
import ipaddress
from pathlib import Path
import secrets
import ssl
import tempfile

from cryptography import x509
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from websockets.asyncio.client import connect
from websockets.asyncio.server import serve
from websockets.exceptions import ConnectionClosed


HOST = "127.0.0.1"
SIGN = ec.ECDSA(hashes.SHA256())


def temporary_tls(directory):
    key = ec.generate_private_key(ec.SECP256R1())
    name = x509.Name([x509.NameAttribute(x509.NameOID.COMMON_NAME, "Offline gate test")])
    now = datetime.now(timezone.utc)
    cert = (x509.CertificateBuilder().issuer_name(name).subject_name(name)
            .public_key(key.public_key()).serial_number(x509.random_serial_number())
            .not_valid_before(now - timedelta(minutes=1)).not_valid_after(now + timedelta(minutes=10))
            .add_extension(x509.SubjectAlternativeName([x509.IPAddress(ipaddress.ip_address(HOST))]), False)
            .sign(key, hashes.SHA256()))
    crt = directory / "fixture.crt"
    pem = directory / "fixture.key"
    crt.write_bytes(cert.public_bytes(serialization.Encoding.PEM))
    pem.write_bytes(key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                                      serialization.NoEncryption()))
    server = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    server.load_cert_chain(crt, pem)
    client = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    client.load_verify_locations(crt)
    pem.unlink()
    return server, client


def uri(server):
    address, port = server.sockets[0].getsockname()
    assert address == HOST
    return f"wss://{HOST}:{port}/socket"


async def exercise(directory):
    tls, trust = temporary_tls(directory)
    # Personal keys are bound by the owner in this fixture. A transferable
    # launcher invite alone must never grant permission to replace a key.
    alice, bob, stranger = [ec.generate_private_key(ec.SECP256R1()) for _ in range(3)]
    approvals = {"a": alice.public_key(), "b": bob.public_key()}
    room = secrets.token_urlsafe(32)
    entered = []
    binary_probe = secrets.token_bytes(128)
    options = dict(ssl=trust, proxy=None, compression=None, open_timeout=3, close_timeout=1)

    async def game(socket):
        # Simulated private upstream, never an actual game's listening port.
        assert socket.request.path == "/socket"
        if socket.request.headers.get("X-Fixture-Room") != room:
            return await socket.close(1008)
        entered.append(True)
        data = await socket.recv()
        await socket.send(data)

    async with serve(game, HOST, 0, ssl=tls, compression=None, max_size=512) as backend:
        async def authorize(socket):
            if socket.request.path != "/socket":
                return await socket.close(1008)
            # A fresh challenge exists for this connection only. No password or
            # device key is sent as a URL parameter, and there is only one try.
            challenge = b"local-admission-test/v1\x00" + secrets.token_bytes(32)
            await socket.send(challenge)
            try:
                async with asyncio.timeout(1):
                    account = await socket.recv()
                    proof = await socket.recv()
                if not isinstance(account, str) or not isinstance(proof, bytes):
                    raise InvalidSignature
                key = approvals.get(account)
                if not key:
                    raise InvalidSignature
                key.verify(proof, challenge, SIGN)
            except (InvalidSignature, TimeoutError):
                return await socket.close(1008)
            except ConnectionClosed:
                return
            headers = {"X-Fixture-Room": room}
            async with connect(uri(backend), additional_headers=headers, **options) as private:
                if approvals.get(account) is not key:
                    return await socket.close(1008)
                await socket.send("admitted")
                await private.send(await socket.recv())
                await socket.send(await private.recv())

        async with serve(authorize, HOST, 0, ssl=tls, compression=None, max_size=512) as entrance:
            async def attempt(label, account, proof, accept=False, revoke=False):
                before = len(entered)
                async with connect(uri(entrance), **options) as client:
                    challenge = await client.recv()
                    assert isinstance(challenge, bytes) and room.encode() not in challenge
                    response = proof(challenge) if callable(proof) else proof
                    if revoke:
                        approvals.pop(account)
                    await client.send(account)
                    await client.send(response)
                    if accept:
                        assert await client.recv() == "admitted"
                        await client.send(binary_probe)
                        assert await client.recv() == binary_probe
                    else:
                        try:
                            await client.recv()
                        except ConnectionClosed as error:
                            assert error.rcvd and error.rcvd.code == 1008
                        else:
                            raise AssertionError("unapproved connection was accepted")
                    assert len(entered) == before + int(accept)
                print("PASS", label)
                return response

            def sign(key):
                return lambda nonce: key.sign(nonce, SIGN)

            previous = await attempt("owner-approved device and binary round trip", "a", sign(alice), True)
            await attempt("room password alone denied", "a", room)
            await attempt("unknown account denied", "other", sign(stranger))
            await attempt("another device cannot use the same identity", "a", sign(stranger))
            await attempt("previous response invalid on a new connection", "a", previous)
            await attempt("another approved player works", "b", sign(bob), True)
            await attempt("revoked while connecting", "a", sign(alice), revoke=True)
            await attempt("revoked account cannot rejoin", "a", sign(alice))
            await attempt("other player unaffected", "b", sign(bob), True)
            assert len(entered) == 3
            print("Only 3 approved sessions reached the isolated backend")


if __name__ == "__main__":
    if not __debug__:
        raise SystemExit("Run without -O")
    with tempfile.TemporaryDirectory(prefix="local-dyson-gate-") as temp:
        asyncio.run(exercise(Path(temp)))
