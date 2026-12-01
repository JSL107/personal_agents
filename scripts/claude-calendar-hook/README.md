# Claude 예약 캘린더 훅

Claude Code의 `CronCreate`, `CronDelete`, `RemoteTrigger`와 세션 시작·종료 훅을 이대리 일정에 연결한다. 이대리 서버의 Claude 일정 API가 반영되어 있어야 캘린더에 표시된다. 현재 기본 주소는 `http://127.0.0.1:3099`다.

```sh
cd scripts/claude-calendar-hook
python3 -B -m unittest -v test_calendar_hook.py test_install.py
/usr/bin/python3 install.py
```

설치기는 기존 `~/.claude/settings.json`의 다른 설정을 유지하고 훅을 추가한다. 훅은 `~/.claude/hooks/idaeri-calendar-hook.py`에 복사된다. `com.idaeri.claude-calendar-hook` 사용자 LaunchAgent가 60초마다 큐 전송을 재시도한다. 큐는 `~/.claude/idaeri-calendar-hook/`에 저장하며 서버가 꺼져 있거나 API가 아직 없으면 요청을 보존한다. 동일 설치 명령을 다시 실행해 갱신할 수 있다.

하루에 여러 번 실행되는 cron은 제외하며 반복 일정은 첫 회차만 표시한다. Claude Code 2.1.330 이후 생성된 세션 반복 예약은 30일 뒤 만료된다. 세션 종료 및 `CronDelete`는 해당 일정만 삭제하고, 클라우드 일정은 세션 종료와 무관하게 유지한다. 비정상 종료된 세션은 다음 세션 시작 시 PID와 프로세스 시작 시각을 확인할 수 있는 경우에만 정리한다.

Claude Code 2.1.333과 로컬 서버에서 세션 예약 생성·취소, 클라우드 루틴 생성·수정·비활성화를 각각 확인했다. Claude CLI에서 루틴을 비활성화하면 캘린더에서 지워진다. Claude 웹에서 루틴을 영구 삭제하는 동작은 로컬 CLI 훅에 전달되지 않으므로, 캘린더에서도 지우려면 CLI에서 먼저 비활성화한다. [Claude 클라우드 예약 관리](https://code.claude.com/docs/en/routines#manage-a-scheduled-task) `--resume`으로 Claude가 기존 예약을 복원해도 현재 훅은 해당 예약을 다시 읽어 등록하지 않는다. 사용자가 도구 실행 도중 세션을 중단하면 Claude가 훅 실행을 취소할 수 있다.
