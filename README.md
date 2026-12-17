# KYSPC · 당신을 위한 복음 G4U

코이노스영생장로교회(KYSPC)의 **주일 복음 나눔 시간 예약** 웹앱입니다.
성도님(또는 초대하신 분)이 주일과 시간(오전 9:30 / 10:30 / 11:30)을 골라 예약하면,
한 시간대에 한 분씩만 예약됩니다.

- 앱 주소: `https://pd15015.github.io/Kyspc-g4u/`
- 백엔드: Google Sheets + Apps Script 웹앱 (`/exec`, 실행: 스크립트 소유자 / 액세스: 모든 사용자)
- 구글 시트: `KYSPC 당신을 위한 복음 G4U` (탭 `Bookings`, `Settings`)

## 화면

1. **주일 선택** — **2027년 1월 3일 주일부터**, 오늘로부터 **최소 2주(14일) 뒤** 주일 중 앞으로 8주일. 기본은 가장 가까운 주일.
2. **시간 선택** — `오전 9:30`, `오전 10:30`, `오전 11:30`. 이미 예약된 시간은 `예약됨`으로 잠깁니다.
3. **신청 정보** — 이름·전화번호(필수), 세례 여부(`네`/`아니오`, 필수), 취소용 4자리 비밀번호(선택, 기본 `0000`).
4. **예약 완료** — 예약번호와 시간을 보여 주고, 필요하면 본인이 바로 취소할 수 있습니다.
5. **관리자** — 아래쪽 `관리자` → PIN 입력 → 전체 예약(이름·전화·세례 여부) 확인과 취소.
   관리자 PIN 은 공개 페이지에 적지 않았습니다(페이지를 여는 누구나 이름·전화를 보게 되므로). 값은 시트 `Settings.admin_pin` 에 있습니다.

## 시트 구조

`Bookings`

| Id | Date | TimeSlot | Name | Phone | Baptized | Pin | CreatedAt |
|---|---|---|---|---|---|---|---|
| `g4u_xxx` | `2026-12-20` | `09:30` | 홍길동 | 571-555-1234 | 네 | `0123` | `2026-12-17 10:34` |

`Settings` (key | value) — 시트에서 값을 고치면 다음 요청부터 바로 적용됩니다.

| key | 기본값 | 설명 |
|---|---|---|
| `admin_pin` | (설정됨) | 관리자 PIN (목록 조회·취소). 시트에서 직접 바꿉니다.
| `max_per_slot` | `1` | 시간대당 인원. `0` 또는 `unlimited` 이면 인원 제한 없음 |
| `slots` | `09:30,10:30,11:30` | 시간대 목록(쉼표 구분) |
| `min_days_ahead` | `14` | 오늘로부터 최소 며칠 뒤 주일부터 예약을 받을지 (14 = 2주 전) |
| `start_date` | `2027-01-03` | 가장 이른 예약 주일. 비우면 기본값으로 다시 채웁니다 |
| `notify_email` | (설정됨) | 새 예약이 들어오면 알림 메일을 받을 주소. 비우면 메일을 보내지 않습니다 |

> `Pin` 은 `appendRow` 로 쓰면 `0000` 이 숫자 `0` 이 되어 버리므로, 시트의 `Pin` 열을 텍스트 서식으로 두고
> `setValues` 로 저장합니다. 값을 직접 고칠 때도 앞자리 0이 사라지지 않게 텍스트로 입력하세요.

## API (`/exec`)

GET·POST 모두 지원하고, GET 에 `callback=함수명` 을 주면 JSONP 로 응답합니다.

| 요청 | 설명 |
|---|---|
| `?api=list` | 공개 시간대 현황. 주일 8개 × 시간대별 `count`·`full` 만 돌려주고 **Phone·Baptized·Pin 은 넣지 않습니다.** `minDaysAhead`·`startDate`·`firstBookable` 도 함께 옵니다. |
| `?api=admin_list&pin=<관리자PIN>` | 전체 예약 (`Id`·`Date`·`TimeSlot`·`Name`·`Phone`·`Baptized`·`CreatedAt`) |
| `?api=book&Date=2027-01-03&TimeSlot=09:30&Name=홍길동&Phone=571-555-1234&Baptized=네&Pin=0123` | 예약. `max_per_slot` 을 넘으면 거절. 주일(일요일)만, `start_date` 이전·지난 날짜·오늘로부터 `min_days_ahead` 미만은 거절. `Baptized` 는 `네`/`아니오` |
| `?api=cancel&id=g4u_xxx&pin=0123` | 취소. 예약의 `Pin` 또는 관리자 `admin_pin` 이면 됩니다 |

## 예약 알림 메일

새 예약이 저장되면 `Settings.notify_email` 주소로 알림 메일이 갑니다(Subject: `[당신을 위한 복음 G4U] 새 예약 - 이름 (날짜 시간)`).
본문에는 날짜·시간·이름·전화번호·세례 여부·예약번호가 들어갑니다.
메일은 `try/catch` 안에서 보내므로 **발송이 실패해도 예약은 그대로 유지됩니다.**
받는 주소를 바꾸거나 끄려면 시트 `Settings` 의 `notify_email` 값을 고치면(비우면 안 보냄) 다음 요청부터 바로 적용됩니다.

## 이 저장소의 `apps-script/Code.gs`

배포본과 같은 코드이며, 공개 저장소이므로 **관리자 PIN 기본값은 `ADMIN_PIN_HERE`, 알림 메일 기본값은 `NOTIFY_EMAIL_HERE`** 자리표시자로 바꿔 두었습니다.
실제 값은 시트 `Settings.admin_pin`·`Settings.notify_email` 이 기준입니다. 수정한 코드를 다시 배포할 때는
`배포 관리 → 수정 → 새 버전` 으로 올리면 `/exec` 주소가 그대로 유지됩니다.

## 운영 메모

- GitHub Pages 는 저장소 **Settings → Pages → Deploy from a branch → `main` / `(root)`** 로 켭니다.
- 시트는 "나만 보기"로 두어도 됩니다. 성도 정보는 웹앱 API 로만 오갑니다.
- 예약 데이터를 지우려면 Apps Script 편집기에서 `clearBookings()` 를 실행합니다.
