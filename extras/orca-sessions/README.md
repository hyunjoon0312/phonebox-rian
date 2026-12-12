# Rian PhoneBox — Orca 세션 (Mac)

PhoneBox의 휴대폰·태블릿 화면에서 Orca 터미널 세션을 골라 Mac에서 연다. 새로 끝난 작업은 **현재·최근** 탭 맨 위에 **완료됨**으로 표시하고, 카드를 누르면 열기와 완료 확인을 함께 처리한다. 이 모듈을 설치하면 기존 PhoneBox에 **Orca 세션** 페이지가 추가된다. 데스크톱 Agent와 Android APK는 현재 원본 PhoneBox를 사용한다.

## 새 Mac에 설치

준비: **macOS**, **Python 3.10 이상**, **Xcode Command Line Tools**, **PhoneBox Agent**, **Orca**. PhoneBox와 Orca를 같은 Mac 사용자로 실행한다. PhoneBox의 기본 로컬 포트는 `8765`다. PhoneBox Agent와 Orca 설치 자체는 이 스크립트가 수행하지 않는다.

Command Line Tools가 없다면 먼저 실행하고 설치를 마친다.

```sh
xcode-select --install
```

터미널에서 저장소를 받고 점검한 뒤 설치한다. 저장소는 설치 후에도 유지할 위치에 둔다.

```sh
git clone https://github.com/hyunjoon0312/phonebox-rian.git
cd phonebox-rian
python3 extras/orca-sessions/install.py --check
python3 extras/orca-sessions/install.py
```

`--check`와 `--dry-run`은 의존성, PhoneBox 설정 API, Orca 메타데이터 조회 연결을 검사하고 변경 여부·추가 항목 수만 출력한다. 설정 파일이나 서비스를 바꾸지 않는다. Orca가 실행 중이어야 이 점검을 통과한다.

일반 설치는 네이티브 클라이언트를 빌드하고, 기존 다른 페이지·단축키·페어링·비밀 값을 보존해 소유 항목만 병합한다. 같은 페이지가 있으면 중복 생성하지 않는다. 설정 버전 충돌 시 최신 설정에 다시 병합한다. 기존에 비활성화한 페이지를 다시 켜지는 않는다. 기기별 허용 페이지 목록이 지정되어 있으면 이 페이지를 추가한다.

휴대폰·태블릿의 PhoneBox를 이 Mac과 USB 또는 Wi-Fi로 연결하면 페이지를 사용할 수 있다. 다른 Mac은 이 과정을 별도로 실행하고 기기에서 해당 Mac으로 연결한다. **세션 목록과 완료 확인 기록은 각 Mac에서 따로 관리한다.** 다른 Mac의 설정·인증 정보·완료 기록을 복사할 필요가 없다.

## 경로와 포트가 다른 경우

`/Applications/Orca.app` 또는 `~/Applications/Orca.app`을 감지한다. 다른 위치는 직접 지정한다.

```sh
python3 extras/orca-sessions/install.py --check --orca-app "$HOME/Apps/Orca.app"
python3 extras/orca-sessions/install.py --orca-app "$HOME/Apps/Orca.app"
```

추가 옵션은 `--orca-cli /absolute/path/to/orca`, `--port 8765`, `--config /absolute/path/to/config.json`, `--state-dir /absolute/path/to/state`다. `--config`는 `--port`로 연결한 PhoneBox 인스턴스의 실제 설정 파일이어야 한다. `--state-dir`은 Unix socket 경로 길이가 104바이트 미만이어야 한다. 에이전트 주소는 `127.0.0.1`로 고정된다. 사용자 경로를 휴대폰에서 입력받지 않는다.

설치 후 저장소를 이동했다면 새 위치에서 설치기를 다시 실행한다. 코드를 업데이트할 때도 `git pull --ff-only` 후 점검·설치를 다시 실행한다. 설치된 원본 앱이나 Orca 앱 파일은 수정하지 않는다.

## 화면과 완료 확인

| 탭 | 내용 |
|---|---|
| 현재·최근 | 새 완료를 **완료됨**으로 맨 위에 표시. 그 아래 확인 필요·응답 대기·작업 중과 **최근 4시간 이내 열거나 작업한 세션**. 새 완료끼리는 최근 완료가 먼저 |
| 지난 세션 | 최근 작업 시간이 4시간을 지난 열린 세션과 최근 활동이 없는 과거 완료·상태 미확인 세션. 이 탭에서도 눌러 Mac에서 열 수 있음 |

모든 열린 세션 카드는 **Mac의 해당 터미널로 이동하고 Orca를 전면으로 가져오는 것**이 기본 동작이다. 완료 카드도 같은 선택 ID로 먼저 연다. Mac의 이동·활성화 성공 응답 뒤에만 클릭 당시의 완료 번호를 자동 확인한다. 오래된 완료 번호, 다른 기기에서 이미 확인한 완료, 작업 재개 때문에 완료 확인이 불가능해져도 세션 열기는 별도로 동작한다. 다음 완료를 잘못 확인하지 않는다.

상단 **직전** 버튼은 현재 세션 바로 전에 성공적으로 연 **다른 세션**으로 돌아간다. A → B로 이동했다면 A를 열고, 다시 누르면 B를 연다. 같은 세션을 연속으로 누르거나 이동에 실패해도 직전 대상은 바뀌지 않는다. 두 세션을 열기 전이나 직전 세션의 창이 닫혀 있으면 버튼을 숨긴다. 이력은 Mac에 저장하므로 화면 재생성·서비스 재시작 뒤에도 유지하며 같은 Mac의 연결 기기들이 공유한다. 기준은 PhoneBox를 통한 성공한 이동이며 Mac에서 직접 누른 탭은 추적하지 않는다.

확인한 완료도 마지막 열기·작업 시점부터 **4시간 동안 현재·최근에 유지**하고 **완료 · 최근 작업**으로 구분한다. 새 완료의 **완료됨** 표시는 실제로 연 뒤 자동 확인한다. 최근 상태 미확인 세션은 **최근 열었음**으로 표시하여 작업 중으로 추정하지 않는다. **최근 작업 보기**로 현재·최근 탭에 돌아올 수 있다. 4시간이 지나면 작업 중·미확인 완료가 아닌 세션만 지난 세션으로 옮긴다. 열기·작업이 다시 발생하면 4시간을 새로 계산한다. 별도의 확인 탭이나 확인 버튼은 없다.

최근 활동은 PhoneBox에서의 성공한 열기, Orca에서 관찰한 작업 중·응답 대기·확인 필요 상태, Orca가 보고한 최근 완료 시각을 기준으로 한다. 설치 이전의 모든 PC 탭 열기 이력을 복원하지는 않는다. 시간 판정은 Mac에서 하므로 휴대폰의 시계 차이에 영향받지 않는다. 창이 닫힌 일반 과거 세션까지 복구해 목록에 넣는 기능은 아니다.

화면이 좁으면 돋보기를 눌러 검색창을 연다. 검색을 닫으면 검색어가 지워진다. 검색은 제목·프로젝트·작업 공간·에이전트에서 찾는다. 검색 중에는 두 탭에 일치하는 개수가 각각 표시된다. 현재 탭에 결과가 없으면 검색어를 유지한 채 다른 탭의 결과로 이동할 수 있다. 긴 제목과 작업 공간 이름은 줄을 바꿔 표시한다. **마지막 선택**은 PhoneBox에서 마지막으로 연 세션이다. 탭에는 합계만 표시한다. 화면 읽기 프로그램은 작업·대기, 새 완료, 최근 4시간 내 나머지 작업의 개수도 안내한다.

선택 중인 카드에는 여는 중·확인 중 상태를 보여준다. 손가락을 누르고 있는 동안 새 목록으로 카드를 바꾸지 않고, 새로고침만으로 일반 작업 카드 순서가 계속 바뀌지 않도록 상태·프로젝트 순으로 정렬한다. 일시적인 연결 끊김에는 마지막 목록을 유지하고 제어를 잠시 끈다. 연결이 복구되면 하단 오류 안내가 사라지고 목록이 다시 활성화된다.

터미널 이동·앱 활성화에 실패하면 완료 표시는 유지한다. 미확인 완료는 창을 닫아도 남는다. 닫힌 카드는 **창 닫힘**과 Mac에서 다시 열라는 안내를 표시하며, 열기 없이 확인 처리하지 않는다. 닫힌 세션의 자동 복원은 지원하지 않는다. 작업을 재개하면 현재·최근 탭으로 돌아가고 다음 완료에는 새로운 확인 번호를 사용한다. 확인 기록 저장에 실패하면 미확인 상태와 재시도 안내를 유지한다.

목록은 약 1초 간격으로 갱신한다. 연결 끊김이나 목록에서 사라짐을 완료로 추정하지 않는다. 관찰 사이에 시작·종료된 짧은 작업과 연결이 끊긴 동안의 전환은 놓칠 수 있다. Orca 내장 채팅은 터미널 포커스 대상으로 제공되지 않아 제외한다. 일반 과거 세션 전체를 가져오는 기능은 아니다.

## 동작과 보관 정보

설치기는 Custom HTML 위젯 `orca-session-list`, 페이지 `orca-sessions`, 단축키 `orca-session-select`, `orca-session-review`, `orca-sessions-refresh`를 등록한다. 이전 화면과의 호환을 위해 `orca-session-open-completed`도 유지한다. 이 페이지를 숨기거나 위젯을 제거하면 다음 검사부터 수집·제어를 멈춘다. 제어는 각 요청에서도 다시 검사한다. 단순히 다른 페이지로 이동하는 것은 비활성화가 아니다.

선택 때마다 Python·Orca CLI·`open` 프로세스를 시작하는 비용을 줄이기 위해 네이티브 socket 클라이언트, 상주 Orca 클라이언트, Mac 앱 활성화 라이브러리를 사용한다. 최근 8초 이내 캐시를 이용하고 오래되면 다시 조회한다. `focus.navigated`와 실제 전면 프로세스를 확인한 뒤 성공으로 표시하며, 결과가 불명확한 이동은 자동 재실행하지 않는다.

Orca에 설치된 `RuntimeClient` 모듈을 읽어 인증·런타임 검증을 재사용한다. 이 모듈의 구현을 복사하거나 인증 정보를 별도로 추출하지 않는다. 설치 경로와 API는 Orca 업데이트로 바뀔 수 있으므로 설치 전 연결을 검사한다. Mac 활성화에는 일부 deprecated SDK API가 포함되어 있다. Windows·Linux는 이 커스텀 모듈의 지원 대상에 포함하지 않는다.

휴대폰에는 제목·프로젝트·작업 공간·에이전트·상태·완료·최근 활동 시각·현재 및 직전 숫자 선택 ID만 보낸다. 제목에 사용자가 적은 민감한 정보가 있을 수 있다. 대화 본문·터미널 출력·인증키·터미널 handle은 보내지 않는다. 휴대폰 입력으로 명령·경로·일반 RPC를 실행할 수 없다. 추가 인터넷 연결이나 TCP 수신 포트도 만들지 않는다.

기본 상태 폴더는 `~/Library/Application Support/PhoneBox/OrcaSessions/`이며 권한은 `0700`이다. `adapter.json`은 이 Mac의 설치 경로·포트, `completions.json`은 완료 확인 기록이다. `activity.json`에는 숫자 세션 ID·현재 및 직전 선택·활동 시각만 저장하며 제목·handle·대화 본문은 넣지 않는다. 성공한 열기는 즉시 저장하고 관찰 중인 활동은 최대 1분 간격 및 작업 종료 시 저장한다. 저장 실패 시 메모리 이력을 유지하고 다음 관찰에서 재시도한다. socket과 JSON 파일은 사용자 전용 `0600`, 실행 파일은 `0700`으로 둔다. `config-before-*.json` 백업에는 기존 PhoneBox 비밀 값이 포함될 수 있으므로 공유하거나 저장소에 넣지 않는다. 기존 launchd 설정이 있으면 `service-before-*.plist`로 함께 보관한다.

## 점검·중지·제거

```sh
python3 extras/orca-sessions/install.py --dry-run
python3 extras/orca-sessions/bridge.py inspect
launchctl print gui/$(id -u)/local.phonebox.orca-sessions
```

`inspect`는 제목을 포함한 로컬 메타데이터를 출력한다. 오류 로그는 상태 폴더의 `bridge-error.log`에 있다. 일반 설치 이후 수동 점검에도 별도 상태 폴더를 쓰려면 `PHONEBOX_ORCA_STATE` 환경 변수로 지정한다.

중지하려면:

```sh
launchctl bootout gui/$(id -u)/local.phonebox.orca-sessions
```

다음 로그인에도 실행하지 않게 하려면 `~/Library/LaunchAgents/local.phonebox.orca-sessions.plist`를 제거한다. PhoneBox 설정에서 소유 페이지와 단축키 4개도 제거하면 된다. 전체 설정을 과거 백업으로 덮어쓰면 그 이후의 다른 변경을 잃을 수 있으므로 필요한 항목만 복구한다.

## 개발 검증

```sh
python3 -m unittest discover -s extras/orca-sessions -v
python3 tools/check-release.py
cd tools/ui-tests
npm ci
npx playwright install chromium
npx playwright test --config playwright.orca.config.js
```

단위 검사는 임시 상태와 가짜 Orca 메타데이터를 사용한다. 활동의 정확한 4시간 경계, 재시작 후 이력 보존·권한·저장 재시도를 검사한다. 화면 검사는 세로·가로 크기에서 상태 분류, 탐색 후 정확한 완료 확인과 최근 작업 유지, 직전 세션 A↔B 전환·중복 선택·실패·화면 재생성, 검색, 닫힌 창, 연결 복구, 늦은 응답·저장 오류, 터치 중 갱신, 제목의 HTML 비실행을 검사한다. 실제 다른 세션의 작업 상태를 바꾸거나 완료로 만들지 않는다. 원본 Agent·Android 코드를 변경하면 원본 `CONTRIBUTING.md`의 검사도 실행한다. 과거 버전의 지연 측정은 새 Mac이나 새 빌드의 최대 지연을 보장하지 않는다.

원본 PhoneBox의 MIT 라이선스와 저작권은 [LICENSE](../../LICENSE)에 있다. 이 디렉터리의 커스텀 코드도 같은 MIT 라이선스를 따른다.
