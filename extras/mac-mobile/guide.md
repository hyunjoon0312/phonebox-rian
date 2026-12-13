# PhoneBox Rian · 다른 Mac과 휴대폰에서 시작하기

Mac과 Android폰을 함께 바꾸면 1번과 2번을 차례대로 실행하세요. Orca 세션 바로가기는 3번에서 추가합니다. Mac을 그대로 쓰고 Android폰만 바꾸면 2번부터 시작합니다. iPhone은 아래 별도 절차를 따르세요.

## 1. Mac에 설치

- ZIP 전체를 새 Mac으로 옮겨 Finder에서 압축을 풉니다. 파일을 따로 꺼내지 마세요.
- 개인 빌드이며 Apple 공증을 받지 않았습니다. 원본을 신뢰할 수 있고 전송 전후 ZIP의 SHA-256이 일치할 때만 실행하세요. 확인하려면 터미널에서 shasum -a 256 다음에 공백을 넣고 ZIP을 끌어다 놓은 뒤 실행합니다.
- 1-Mac.command를 더블 클릭합니다. macOS에서 실행을 막으면 시스템 설정 → 개인정보 보호 및 보안에서 해당 파일의 실행 허용 여부를 확인하세요. 보안 설정 전체를 끌 필요는 없습니다.
- Apple Silicon 또는 Intel에 맞는 버전이 설치되고 로그인할 때 백그라운드에서 시작합니다. 브라우저 설정 주소는 기본 http://127.0.0.1:8765 입니다. Dock 아이콘이 없어도 정상입니다.
- 새 설치는 한국어와 가로 화면을 사용합니다. 날씨 위치와 관심 종목, 단축키를 확인하세요. Mac 화면을 잠그면 패널은 시계로 전환됩니다. Mac 단축키를 쓰려면 요청받은 손쉬운 사용 권한을 확인하세요.
- Claude Code, Codex 사용량은 새 Mac의 로그인과 이용 기록에 따라 나타납니다. 계정별로 제공되는 기간이 다를 수 있습니다. 이전 Mac의 계정, 개인 설정, 페어링 정보와 사용 기록은 옮기지 않습니다.

## 2. Android폰에 설치

1. Android 5 이상에서 최신 상태로 업데이트한 WebView와 데이터 전송용 USB 케이블을 사용하세요. 기존 Mac으로 연결된 다른 Android폰은 잠깐 분리합니다.
2. 휴대폰 개발자 옵션에서 USB 디버깅을 켜고 잠금 해제 후 연결합니다. 본인이 신뢰하는 Mac인지 확인하고 디버깅 요청을 허용합니다.
3. 2-Android.command를 실행합니다. adb가 없으면 Google Platform-Tools 다운로드에 동의할지 묻습니다. 처음에는 휴대폰에서 허용한 뒤 한 번 더 실행해야 할 수 있습니다.
4. PhoneBox를 열고 Mac 설정의 연결 상태를 확인하세요. 다른 휴대폰을 추가할 때도 한 대씩 설치합니다.

서명이 같은 기존 앱은 데이터를 유지한 채 업데이트합니다. INSTALL_FAILED_UPDATE_INCOMPATIBLE은 서명 충돌, VERSION_DOWNGRADE는 설치된 앱이 더 최신이라는 뜻입니다. 설치기가 기존 앱을 삭제하지는 않습니다. 삭제 시 폰에만 있는 설정과 기록이 사라지므로 먼저 보존할 데이터를 확인하세요.

## Wi-Fi로 연결하기

Android에서는 PhoneBox-Rian.apk를 휴대폰으로 옮겨 직접 설치해도 됩니다. 이 경우 2번은 생략합니다. 설치 출처 허용이 필요하면 설치 후 다시 꺼두세요.

두 기기를 같은 신뢰할 수 있는 네트워크에 연결하세요. Mac 설정 → 일반 → Wi-Fi 및 Tailscale에서 무선 연결을 켜고 저장한 뒤 에이전트를 다시 시작하세요. Mac에서 휴대폰 페어링 QR을 띄우고 PhoneBox로 스캔합니다. Mac 또는 휴대폰을 바꿀 때마다 새로 페어링하세요.

## 3. Orca 세션 바로가기 추가

- Mac에 Orca를 응용 프로그램 폴더에 설치하고 같은 계정으로 실행해 두세요. Python 3.10 이상과 Xcode Command Line Tools가 필요합니다. 필요하면 터미널에서 xcode-select --install을 실행하고, Python은 python.org 또는 Homebrew의 brew install python으로 설치합니다.
- 3-Orca.command를 더블 클릭하세요. 새 설치 기준으로 비활성 페이지를 포함해 총 10개 페이지와 단축키 15개가 됩니다. 목록과 완료 확인 기록은 Mac마다 따로 유지됩니다.
- 연결 검사에서 실패하면 PhoneBox 설정과 Orca가 열리는지 확인하세요. 경로나 버전이 다르면 Orca/README.md를 참고하세요.

## iPhone과 iPad · 실험 버전

1. iPhone-Xcode.zip을 풉니다. PhoneBox-iOS 폴더 안의 android 폴더에도 공용 화면 파일이 있으므로 함께 유지하세요.
2. Xcode 16 이상에서 PhoneBox-iOS/ios/PhoneBox/PhoneBox.xcodeproj를 엽니다. 필요한 iOS 플랫폼을 Xcode에 설치하세요. 미리 생성한 프로젝트라 XcodeGen은 생략할 수 있습니다.
3. PhoneBox 타깃 → Signing & Capabilities에서 본인 Team을 선택하고 필요하면 Bundle Identifier를 고유한 값으로 바꿉니다. iOS 15 이상 기기를 선택해 Run을 실행합니다. 배포용 서명이나 설치용 IPA는 포함하지 않습니다.
4. 첫 연결은 위의 Wi-Fi 페어링 절차를 따릅니다. 이후 USB에서도 해당 페어링을 사용합니다. Android 전용 기능은 차이가 있습니다.

## 기존 설치와 복구

- 새 Mac에서는 자동 업데이트가 꺼져 있습니다. 기존 Mac에서 원본 배포판(ersinkoc/phonebox)을 사용했다면 잠금 시계 등 맞춤 기능을 유지하기 위해 업데이트 저장소를 hyunjoon0312/phonebox-rian으로 바꾸고 자동 업데이트를 끕니다. 다른 저장소를 지정한 경우에는 기존 설정을 유지합니다.
- 설치 위치는 ~/Library/Application Support/PhoneBox 입니다. 1번은 기존 에이전트를 잠시 멈추고 Backups 폴더에 백업합니다. 기동 검증에 실패하면 직전 설치 복원을 시도합니다. Orca 설정 백업은 OrcaSessions에 있습니다. 백업에는 개인 정보가 있어 다른 기기로 옮기지 마세요.
- 기존 PhoneBox.app이 로그인 시 실행된다면 앱의 자동 실행을 해제하고 종료한 뒤 다시 시도하세요. 설정 주소의 포트를 다른 프로그램이 쓰는 경우 해당 프로그램을 확인하세요.
- 설치 후에는 압축을 푼 폴더를 옮겨도 됩니다. 각 .command를 터미널에서 --check 옵션으로 실행하면 설치 전 점검만 진행합니다.
