# Breezeload Python SDK

Standard-library-only client for the [Breezeload](../README.md) download manager.

```bash
pip install ./sdk           # from a checkout
# or: pip install breezeload  (once published)
```

```python
from breezeload import BreezeloadClient

client = BreezeloadClient("http://127.0.0.1:8787", api_key="bl_...")

task = client.add("https://example.com/ubuntu.iso", connections=8)
done = client.wait(
    task["id"],
    on_progress=lambda t: print(f'{t["progress"]}% · {t["speed"]} B/s'),
)
print(done["path"])
```

Environment variables `BREEZELOAD_URL` and `BREEZELOAD_API_KEY` are used when
arguments are omitted.

## Methods

| Method | Description |
|---|---|
| `add(url, **options)` / `create` | Create a download |
| `add_many(urls, **options)` | Create several downloads |
| `list_tasks(status=None, q=None, limit=None, offset=None, order=None)` | List downloads |
| `get(id)` | Fetch one download |
| `pause(id)` / `resume(id)` / `cancel(id)` | Control a download |
| `retry(id, fresh=False)` | Retry (optionally from zero) |
| `remove(id, delete_file=False)` | Remove the task, optionally its file |
| `wait(id, timeout=None, interval=0.5, on_progress=None, throw_on_error=True)` | Block until finished |
| `download(url, timeout=None, **options)` | `add` + `wait` |
| `stats()` / `config()` / `update_config(patch)` / `verify()` | Server info |
| `events()` | Iterator of SSE events (`{"event": ..., "data": ...}`) |

Errors raise `BreezeloadError` with `status`, `code`, `details` and `body` attributes.
