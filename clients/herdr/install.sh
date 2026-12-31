#!/bin/zsh
# Herdr 앱에 사무실을 설치한다. 다시 실행하면 코드만 새로 맞추고, 그림은 없을 때만 만든다.
# zsh clients/herdr/install.sh            HERDR_APP_HOME 을 주면 그 폴더에 설치한다.
set -euo pipefail
here=${0:A:h}
mods=${HERDR_APP_HOME:-$HOME/.config/herdr-app}/mods
[[ -d ${mods:h} ]] || { echo "Herdr 설정 폴더가 없습니다: ${mods:h}" >&2; exit 1; }

# 새 그림을 먼저 갖춘 뒤 코드를 바꾼다. 원화는 콘솔 앱에서 치웠지만git 이력에 남아 있다.
if [[ ! -f $mods/office/art/room.jpg || ! -f $mods/office/art/19-type-3.png || ! -f $mods/idaeri/faces/mechanic-writing.png ]]; then
  source=$(mktemp -d)
  trap 'rm -rf "$source"' EXIT
  cozy=clients/idaeri-console/Sources/IdaeriConsole/Resources/cozy
  cd "$(git -C "$here" rev-parse --show-toplevel)"
  git archive '5c82689fd^' $cozy/characters | tar -x -C "$source"
  git archive '123bf2ad5^' $cozy/furniture-3d $cozy/rooms | tar -x -C "$source"
  python3 "$here/art.py" "$source/$cozy" "$mods"
fi

# Herdr 가 만드는 파일(gpui-kit.d.ts, jsconfig.json)과 그림은 지우지 않는다.
for mod in office idaeri; do
  mkdir -p "$mods/$mod"
  rsync -a --delete --exclude art --exclude faces --exclude gpui-kit.d.ts --exclude jsconfig.json --exclude '*.test.mjs' "$here/$mod/" "$mods/$mod/"
done
# mod 는 자기 폴더 밖을 불러올 수 없어 같은 규칙 파일을 하나 더 둔다.
cp "$here/idaeri/stage.js" "$mods/office/idaeri-stage.js"
echo "설치했습니다: $mods/office, $mods/idaeri"
