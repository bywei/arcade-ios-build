"""Probe one mapped backup file without exposing account credentials or proxying its bytes."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import sys
import time
from urllib.error import HTTPError
from urllib.parse import urljoin, urlsplit
from urllib.request import Request, build_opener, HTTPRedirectHandler


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, request, fp, code, message, headers, newurl):
        return None


def verify(ticket):
    expected_bytes, expected_hash = int(ticket['bytes']), ticket['sha256']
    if expected_bytes < 1 or len(expected_hash) != 64:
        raise ValueError('Invalid expected file identity')
    address = ticket['url']; initial_host = urlsplit(address).hostname
    hosts = set(ticket['allowedHosts']); headers = ticket.get('headers') or {}
    if any(key.lower() not in ('user-agent', 'referer', 'x-download-token') for key in headers):
        raise ValueError('Unexpected download headers')
    opener = build_opener(NoRedirect())
    for _ in range(6):
        url = urlsplit(address)
        if url.scheme != 'https' or url.hostname not in hosts or url.username or url.password or url.port not in (None, 443):
            raise ValueError('Download host is not allowed')
        forwarded = dict(headers) if url.hostname == initial_host else {}
        forwarded['Accept-Encoding'] = 'identity'
        try:
            response = opener.open(Request(address, headers=forwarded), timeout=30)
        except HTTPError as error:
            if error.code in (301, 302, 303, 307, 308) and error.headers.get('Location'):
                address = urljoin(address, error.headers['Location']); error.close(); continue
            raise ValueError('Download failed: HTTP %s' % error.code) from None
        with response:
            digest = hashlib.sha256(); count = 0
            while True:
                chunk = response.read(262144)
                if not chunk: break
                count += len(chunk)
                if count > expected_bytes: raise ValueError('Downloaded file is larger than expected')
                digest.update(chunk)
            if count != expected_bytes or digest.hexdigest() != expected_hash:
                raise ValueError('Downloaded file bytes/SHA-256 mismatch')
            return {'bytes': count, 'sha256': digest.hexdigest(), 'matched': True}
    raise ValueError('Too many download redirects')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--provider', choices=('quark', 'cmcc'))
    parser.add_argument('--mapping', type=Path, help='Private source object with fileId/accountKey/bytes/sha256/format')
    parser.add_argument('--api', default='https://childhood.kugent.com/prod-api')
    parser.add_argument('--ticket', type=Path, help='Use an already issued short-lived ticket on a second network')
    parser.add_argument('--write-ticket', type=Path, help='Save short-lived ticket privately for the second-network test')
    parser.add_argument('--location', required=True, help='Operator label for this network, e.g. server or tv-network')
    parser.add_argument('--output', type=Path, required=True, help='Receipt without signed URL or credentials')
    args = parser.parse_args()
    if args.ticket:
        ticket = json.loads(args.ticket.read_text(encoding='utf-8'))
    else:
        if not args.provider or not args.mapping:
            parser.error('--provider and --mapping are required without --ticket')
        if args.api.rstrip('/') != 'https://childhood.kugent.com/prod-api':
            raise ValueError('Use the configured production API')
        token = os.environ.get('ARCADE_ADMIN_TOKEN', '')
        if not token: raise ValueError('Set ARCADE_ADMIN_TOKEN to an existing administrator session')
        body = args.mapping.read_bytes()
        request = Request(args.api.rstrip('/') + '/admin/arcade/resources/cloud/' + args.provider + '/download-probe', data=body,
                          headers={'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json'})
        with build_opener(NoRedirect()).open(request, timeout=60) as response:
            ticket = json.loads(response.read(2097152).decode('utf-8'))
    if args.write_ticket:
        args.write_ticket.write_text(json.dumps(ticket, ensure_ascii=False), encoding='utf-8')
        os.chmod(args.write_ticket, 0o600)
    result = verify(ticket)
    result.update(location=args.location, verifiedAt=time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()))
    args.output.write_text(json.dumps(result, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print('Verified bytes and SHA-256. Receipt: ' + str(args.output))


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        # urllib exceptions can contain the complete signed URL: never print them.
        print('Verification failed. Check the mapping, authorization, expiry and network. Type: ' + type(error).__name__, file=sys.stderr)
        raise SystemExit(1)
