# Claude 예약 캘린더 훅

Claude Code의 `CronCreate`, `CronDelete`, `RemoteTrigger`와 세션 시작·종료 훅을 이대리 일정에 연결한다. 이대리 서버의 Claude 일정 API가 반영되어 있어야 캘린더에 표시된다. 현재 기본 주소는 `http://127.0.0.1:3099`다.

```sh
cd scripts/claude-calendar-hook
python3 -B -m unittest -v test_calendar_hook.py test_install.py
/usr/bin/python3 install.py
```

설치기는 기존 `~/.claude/settings.json`의 다른 설정을 유지하고 훅을 추가한다. 훅은 `~/.claude/hooks/idaeri-calendar-hook.py`에 복사된다. `com.idaeri.claude-calendar-hook` 사용자 LaunchAgent가 60초마다 큐 전송을 재시도한다. 큐는 `~/.claude/idaeri-calendar-hook/`에 저장하며 서버가 꺼져 있거나 API가 아직 없으면 요청을 보존한다. 서버가 요청 자체를 거절하면(400·409·410·413·414·422) 재시도해도 성공할 수 없어 큐에서 빼고 같은 DB 의 `dropped_events` 에 남긴다 — 그대로 두면 뒤의 요청까지 영영 못 나간다. 동일 설치 명령을 다시 실행해 갱신할 수 있다.

서버가 3099 외의 포트에서 실행되면 설치할 때 `--url` 또는 `IDAERI_CALENDAR_BASE_URL`로 루프백 주소를 지정한다. `--url`이 환경변수보다 우선한다. 이대리 서버에 `CONSOLE_REMOTE_TOKEN`을 설정했다면 같은 값을 훅 설치기의 `IDAERI_CONSOLE_TOKEN`에 전달한다. 이전 환경변수 `IDAERI_CALENDAR_CONSOLE_TOKEN`도 사용할 수 있다. 토큰을 명령 인자나 셸 명령 기록에 직접 적지 않는다.

```sh
export IDAERI_CALENDAR_BASE_URL=http://127.0.0.1:3100
read -rs 'IDAERI_CONSOLE_TOKEN?이대리 콘솔 토큰: '
echo
export IDAERI_CONSOLE_TOKEN
/usr/bin/python3 install.py
unset IDAERI_CONSOLE_TOKEN
```

설정은 `~/.claude/idaeri-calendar-hook/config.json`에 저장한다. 설치기는 디렉터리 권한을 `0700`, 설정 파일 권한을 `0600`으로 유지한다. 일반 Claude 훅과 LaunchAgent 재시도는 같은 설정을 읽는다. 재설치 시 환경변수를 생략하면 이전 주소와 토큰을 유지한다. 토큰을 제거하려면 `IDAERI_CONSOLE_TOKEN='' /usr/bin/python3 install.py`를 실행한다. 주소를 기본값으로 돌리려면 `/usr/bin/python3 install.py --url http://127.0.0.1:3099`를 실행한다. 주소는 `http://127.0.0.1:<포트>`, `http://localhost:<포트>`, `http://[::1]:<포트>`만 허용한다. 설정 파일 권한이 느슨해지거나 설정이 잘못되면 전송을 중단하고 큐에 보존하므로 권한과 값을 고친 뒤 재설치하면 된다. HTTP 리다이렉트는 따르지 않아 콘솔 토큰을 다른 주소에 보내지 않는다.

하루에 여러 번 실행되는 cron은 제외하며 반복 일정은 첫 회차만 표시한다. 세션 반복 예약은 Claude Code 가 생성 후 7일에 만료시킨다(`CronCreate` 도구 설명 기준). 세션 종료 및 `CronDelete`는 해당 일정만 삭제하고, 클라우드 일정은 세션 종료와 무관하게 유지한다. 비정상 종료된 세션은 다음 세션 시작 시 PID와 프로세스 시작 시각을 확인할 수 있는 경우에만 정리한다.

Claude Code 2.1.333과 로컬 서버에서 세션 예약 생성·취소, 클라우드 루틴 생성·수정·비활성화를 각각 확인했다. Claude CLI에서 루틴을 비활성화하면 캘린더에서 지워진다. Claude 웹에서 루틴을 영구 삭제하는 동작은 로컬 CLI 훅에 전달되지 않으므로, 캘린더에서도 지우려면 CLI에서 먼저 비활성화한다. [Claude 클라우드 예약 관리](https://code.claude.com/docs/en/routines#manage-a-scheduled-task) `--resume`으로 Claude가 기존 예약을 복원해도 현재 훅은 해당 예약을 다시 읽어 등록하지 않는다. 사용자가 도구 실행 도중 세션을 중단하면 Claude가 훅 실행을 취소할 수 있다.
