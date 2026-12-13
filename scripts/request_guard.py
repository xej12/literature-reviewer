"""Refuse browser requests that do not come from this application's own page.

Binding to loopback does not keep other origins out: a web page can send
cross-site POSTs to 127.0.0.1, and a foreign domain can be rebound to the
loopback address. Every request must therefore name this loopback host, and
anything a browser labels as cross-site is refused before reaching a handler.
"""
from http import HTTPStatus

LOOPBACK_HOSTS = ('127.0.0.1', 'localhost')
SAME_ORIGIN_SITES = ('same-origin', 'none')
MAX_DRAINED_BODY = 2_000_000


def refusal(method, headers, port):
    """Return a user-facing reason to refuse the request, or None to accept."""
    allowed = {f'{name}:{port}' for name in LOOPBACK_HOSTS}
    host = (headers.get('Host') or '').strip().lower()
    if host not in allowed:
        return '请通过本电脑地址 http://127.0.0.1:%d 打开本工具。' % port
    # Fetch Metadata is absent in older browsers and non-browser clients.
    site = headers.get('Sec-Fetch-Site')
    if site is not None and site not in SAME_ORIGIN_SITES:
        return '请求来源无效，请在本工具页面内操作。'
    if method.upper() in ('GET', 'HEAD', 'OPTIONS'):
        return None
    # Browsers attach Origin to every cross-site POST, whatever its mode.
    origin = headers.get('Origin')
    if origin is not None and origin.strip().lower() != 'http://' + host:
        return '请求来源无效，请刷新本电脑页面后重试。'
    return None


def reject(handler, reason, status=HTTPStatus.FORBIDDEN, drain=MAX_DRAINED_BODY):
    """Answer a refused request and tell the caller not to dispatch it.

    What the client sent but no handler read is drained first: a closed
    socket with unread data resets the connection and the answer is lost.
    """
    try:
        handler.drain(drain)
    except OSError:
        pass
    handler.close_connection = True
    try:
        handler.send_json({'error': reason}, status)
    except OSError:
        pass  # The client may already have gone away.
    return False
