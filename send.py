"""Driver example. Accept the local URL via hidden input or CODEAGENT_URL."""

import os, sys, getpass, urllib.request, urllib.parse, urllib.error, json, base64

u = urllib.parse.urlsplit(
    os.getenv("CODEAGENT_URL")
    or getpass.getpass("粘贴服务打印的完整地址（隐藏输入）: ")
)
if u.scheme != "http" or u.hostname != "127.0.0.1" or not u.fragment:
    sys.exit("需要本机带令牌的完整地址")
data = (
    json.dumps({"text": " ".join(sys.argv[1:])}).encode() if len(sys.argv) > 1 else None
)
r = urllib.request.Request(
    f"http://127.0.0.1:{u.port}" + ("/prompt" if data else "/state"),
    data=data,
    headers={
        "Authorization": "Bearer " + u.fragment,
        "Content-Type": "application/json",
    },
)
try:
    result = json.load(
        urllib.request.build_opener(urllib.request.ProxyHandler({})).open(r, timeout=5)
    )
    if "tail_b64" in result:
        result["tail"] = base64.b64decode(result.pop("tail_b64")).decode(
            errors="replace"
        )
    print(json.dumps(result, ensure_ascii=False, indent=2))
except urllib.error.HTTPError as e:
    sys.exit(f"{e.code} " + e.read().decode())
