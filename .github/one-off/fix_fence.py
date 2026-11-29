# 公開済み記事2件のコードブロック記号を単独の行に直した本文で上書きする一回限りのスクリプト（実行後に削除する）
# 直した本文は .github/one-off/fence/<記事ID>.md。上書き前の本文が想定どおりか（ハッシュ一致）を確かめてから更新する
import hashlib, json, os, time, urllib.request

EXPECTED = {
    '173e96d65eeca4c743dc': '83862dbf2ccb17fe214fb9d390e2a0b9484524c76ddeba2e792e8e90784757b9',
    '0d354bb083811673bab4': 'f8b5bbd330ee843a6c806deee0e8317e2089da1ff1ce1ef6543cf80b2bf8bfbc',
}
TOKEN = os.environ['QIITA_ACCESS_TOKEN']
HERE = os.path.dirname(os.path.abspath(__file__))


def call(method, path, data=None):
    req = urllib.request.Request('https://qiita.com/api/v2' + path, method=method,
                                 data=None if data is None else json.dumps(data).encode(),
                                 headers={'Authorization': 'Bearer ' + TOKEN, 'Content-Type': 'application/json'})
    with urllib.request.urlopen(req) as r:
        return json.load(r)


fail = 0
for item_id, sha in EXPECTED.items():
    try:
        body = open(os.path.join(HERE, 'fence', item_id + '.md'), encoding='utf-8').read()
        a = call('GET', '/items/' + item_id)
        if a['body'] == body:
            print(item_id, 'skip（既に直っている）')
            continue
        if hashlib.sha256(a['body'].encode()).hexdigest() != sha:
            print(item_id, 'NG（本文が想定と違うので更新しない）')
            fail += 1
            continue
        call('PATCH', '/items/' + item_id, {
            'title': a['title'], 'body': body, 'private': a['private'],
            'tags': [{'name': t['name'], 'versions': t.get('versions', [])} for t in a['tags']]})
        after = call('GET', '/items/' + item_id)
        ok = after['body'] == body
        print(item_id, 'OK' if ok else 'NG（更新後の本文が一致しない）')
        fail += 0 if ok else 1
    except Exception as ex:
        print(item_id, 'ERROR', ex)
        fail += 1
    time.sleep(1)
print('fail', fail, '/', len(EXPECTED))
raise SystemExit(1 if fail else 0)
