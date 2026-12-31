# Herdr 사무실

[Herdr](https://herdr.dev) 앱 사이드바에 「내 결재함」을 띄우는 확장이다. Herdr 의 Agents 목록은 AI 가 일하는 중인지를 보여 주고, 사무실은 **내가 무엇을 해 줘야 하는지**를 보여 준다.

- 멈춘 세션의 마지막 보고에서 `남은 일` 블록을 읽어 `(직접)` 이 붙은 항목만 모은다. 보고 뒤에 답을 보낸 세션은 뺀다.
- 급한 순서로 세운다: 선택을 기다리며 멈춤 → 날짜가 있음 → 결정 → 확인 → 아직 때가 아님.
- 누르면 그 자리에서 답하거나, `했어요`·`나중에` 로 치우거나, 터미널로 간다.
- 이대리의 승인 대기, 실패, PR 회수도 같은 줄에 선다. 이대리 서버는 `127.0.0.1:3099` 로 본다. 서버에 `CONSOLE_REMOTE_TOKEN` 을 설정했으면 조회만 되고 승인·재시도·심부름은 거절된다.

## 설치

macOS, Python 3 와 Pillow, 얕지 않은 clone 이 필요하다(원화를 git 이력에서 꺼낸다).

```sh
zsh clients/herdr/install.sh
```

그다음 쓰고 있는 레이아웃(`~/.config/herdr-app/layouts/<이름>.json`)의 사이드바 `children` 에서 맨 아래 블록 앞에 두 칸을 넣는다. 레이아웃은 사람마다 달라 설치 스크립트가 고치지 않는다.

```json
{ "id": "office-room", "type": "block", "content": { "mod": "office", "props": { "part": "mini" } }, "size": { "px": 172 } },
{ "id": "office", "type": "block", "content": { "mod": "office", "props": { "part": "strip" } }, "size": { "px": 34 } }
```

접고 펴기는 아래 한 줄을 누르거나 `herdr-app do office.toggle` 로 한다. 지울 때는 두 칸을 레이아웃에서 빼고 `mods/office`, `mods/idaeri` 를 지운다.

## 파일

| 파일 | 맡은 일 |
|---|---|
| `office/asks.js` | 보고에서 할 일 뽑기, 급한 순서 정하기 |
| `office/desk.js` | 세션 화면 읽기, 이대리 소식과 심부름 |
| `office/mini.js` | 사이드바의 작은 사무실 그리기 |
| `office/office.js`, `office/main.js` | 전체 사무실의 자리·걷기 규칙, 화면과 카드 |
| `office/send.js` | 세션에 보낼 글이 셸 명령으로 실행되지 않게 바꾸기 |
| `idaeri/` | 승인 창, 이대리에게 시키고 답 받기(사무실이 함께 쓴다) |

검사는 `pnpm test:herdr`, 앱 안에서의 검사는 `herdr-app check ~/.config/herdr-app/mods/office` 로 한다.
