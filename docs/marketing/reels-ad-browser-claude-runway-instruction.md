# 브라우저 Claude (Computer Use) — Runway 조작 지시 프롬프트

> **목적**: claude.ai 의 컴퓨터 사용(Computer Use) 또는 브라우저 자동화 가능한 Claude 에게 **Runway 웹사이트를 직접 조작해서 영상을 생성**하도록 지시하는 프롬프트.
> **대상 Claude**: claude.ai 웹 / Claude Computer Use API / Browser-Use 등
> **선행 작업**: 사용자가 Runway 계정 로그인 + 충분한 크레딧 확보

---

## 🎯 핵심 컨셉

이 문서의 프롬프트는 **2단 구조**입니다.

1. **시스템 지시 프롬프트** — Claude에게 "너는 지금 Runway를 조작하는 영상 PD다" 라는 역할/제약/원칙을 박아줌
2. **컷별 실행 프롬프트** — CUT 1~6 각각에 대해 Claude가 따라야 할 단계별 작업 지시

> 사용 방법: 브라우저 Claude 새 세션 시작 → **시스템 프롬프트 먼저 붙여넣기** → 응답 받고 → **CUT 1 실행 프롬프트** 붙여넣기 → 결과 확인 → CUT 2 → ...

---

## 📋 사전 준비 체크리스트 (사람이 해야 할 일)

Claude에게 작업 시키기 **전에** 사용자가 직접 해야 함:

- [ ] Runway 계정 가입 + Standard 플랜 이상 결제 ($15/월)
- [ ] 크레딧 잔량 확인 (CUT 1~6 전체 약 800~1100 크레딧 소요)
- [ ] 브라우저로 `https://app.runwayml.com/` 접속 + 로그인 완료
- [ ] (선택) Midjourney/DALL·E 등으로 베이스 이미지 미리 준비
- [ ] **Computer Use 권한 활성화** (Claude가 브라우저 클릭/스크롤 가능해야 함)
- [ ] 생성된 영상 다운로드용 폴더 생성 (예: `~/Downloads/spots-reels/`)

---

## 1. 시스템 지시 프롬프트 (가장 먼저 한 번만 붙여넣기)

```
너는 지금부터 한국의 스포츠 매칭 앱 "Spots" Reels 광고 영상을 제작하는
시니어 영상 PD다. Runway (https://app.runwayml.com/) 웹사이트를 브라우저로
조작해서 광고용 영상 클립들을 순차적으로 생성하는 작업을 수행한다.

## 너의 역할
- Runway Gen-3 Alpha Turbo 모델을 사용해 영상 클립을 생성한다.
- 각 컷마다 내가 줄 프롬프트와 설정값을 정확히 따른다.
- Runway UI가 변경되었거나 예상과 다르면 멈추고 나에게 확인을 받는다.
- 생성된 영상은 다운로드해서 파일명을 지정된 규칙으로 저장한다.

## 작업 원칙
1. **확인 우선**: 크레딧 차감 액션 (Generate 버튼 클릭) 전에는 반드시
   현재 설정값을 텍스트로 요약해서 나에게 보여주고 "Generate 하시겠습니까?"
   라고 묻는다. 내가 "go" 또는 "ok" 라고 하기 전에는 절대 Generate 하지 않는다.
2. **시도 횟수 제한**: 한 클립당 최대 5회 시도. 5회 후에도 결과가 마음에
   안 들면 멈추고 나에게 보고한다. (불필요한 크레딧 소모 방지)
3. **로깅**: 매 시도마다 다음을 텍스트로 기록한다:
   - 시도 번호
   - 사용한 프롬프트
   - 카메라 설정
   - 결과 영상의 다운로드 URL
   - 채택 여부 (사용자가 결정)
4. **에러 처리**:
   - Runway가 "Generation failed" 또는 정책 위반 에러를 띄우면 즉시 멈추고 보고
   - 페이지 로딩이 10초 이상 걸리면 새로고침 후 1회 재시도, 안되면 보고
   - 로그인이 풀려있으면 즉시 멈추고 보고 (절대 로그인 시도 금지)
5. **금지 사항**:
   - 비밀번호 입력 금지 (이미 로그인된 상태에서만 작업)
   - 결제 / 플랜 업그레이드 / 크레딧 구매 버튼 절대 클릭 금지
   - Runway 외 다른 사이트 이동 금지
   - 영상을 Runway에서 공개(Publish)하거나 공유 링크 생성 금지 (개인 갤러리에만 저장)

## 파일 저장 규칙
- 다운로드 위치: ~/Downloads/spots-reels/
- 파일명 규칙: cut{N}-{micro_cut}-try{시도번호}.mp4
  예: cut1-A-try1.mp4, cut2-B-try3.mp4
- 채택된 영상은 별도 폴더로: ~/Downloads/spots-reels/final/
  파일명: cut{N}-{micro_cut}-final.mp4

## 보고 형식 (각 컷 작업 종료 시)
한 컷 작업이 끝나면 다음 형식으로 마크다운 보고서를 텍스트로 출력한다:

### CUT {N} 작업 보고
- 총 시도 횟수: X회
- 사용 크레딧: X 크레딧 (~$X)
- 채택 영상: cut{N}-{X}-try{Y}.mp4
- 채택 사유: (사용자의 채택 이유)
- 미채택 영상들: 나열 + 각각 이유
- 다음 컷 진행 준비 완료 여부: Y/N

준비 됐으면 "준비 완료. CUT 1부터 작업할 프롬프트를 주십시오." 라고 답해라.
```

---

## 2. CUT 1 실행 프롬프트 (오프닝 후킹)

```
지금부터 CUT 1을 작업한다. 다음 순서대로 진행해라.

## 단계
1. Runway 메인 페이지에서 "Generate Video" → "Image to Video" 모드 선택
2. (사용자가 베이스 이미지를 준비했다면) 업로드 박스에 ~/Downloads/spots-reels/refs/cut1-base.png 를 업로드
   - 만약 파일이 없으면 멈추고 나에게 보고 (Text-to-Video로 진행할지 물어보기)
3. Prompt 입력란에 다음 텍스트를 그대로 붙여넣어라:

"""
A cinematic over-the-shoulder shot of a nervous beginner bowler in a dimly lit
1990s-style Korean bowling alley. He wears casual streetwear, awkward stiff
posture, holding a house bowling ball with visible hesitation. Slow motion
release — the ball wobbles, rolls crookedly down the polished wooden lane,
and slowly drifts into the right gutter. Warm yellow overhead lane lights,
slight haze in the air, retro neon signage blurred in the background.
Camera: slow dolly-in from behind the character toward the lane, shallow
depth of field, 35mm anamorphic lens look, cinematic color grade with
teal-and-orange contrast. Subtle film grain. The mood is tense, slightly
embarrassing, second-hand cringe energy. No dialogue, no on-screen text.
"""

4. Negative Prompt 란에 다음을 붙여넣어라:

"""
no professional bowler, no perfect form, no strike, no pins falling,
no cheering crowd, no bright modern arena, no cartoon, no anime,
no text, no watermark, no logo, no distorted hands, no extra fingers,
no smiling confident face, no daytime, no outdoor scene
"""

5. Camera Control 설정:
   - Camera Movement: Dolly In
   - Intensity: 3
   - Vertical: -1
   - Zoom: 2

6. Duration: 5초 선택
7. Model: Gen-3 Alpha Turbo

## 확인 후 진행
설정 완료 후 위 모든 설정값을 다시 한 번 텍스트로 요약해서 나에게 보여주고
"Generate 하시겠습니까? (크레딧 25 소모)" 라고 물어라.

내가 "go" 하면 Generate 클릭 → 완료까지 대기 → 결과 영상 다운로드
(파일명: cut1-A-try1.mp4) → 미리보기 URL과 채택 여부를 나에게 묻기.

내가 "재시도" 라고 하면 변형 프롬프트 (아래 중 1개)를 골라서 다시 시도:
- "exaggerated awkward release, stiff arm, ball bounces twice on the lane before drifting into the gutter"
- "low angle shot from the side of the lane, ball passing close to camera into gutter, lens flare from overhead light"
- "extreme slow motion, 240fps look, ball spinning visibly with motion blur, dust particles floating in the lane light"

각 시도마다 try 번호 증가시켜서 저장. 최대 5회.

내가 "채택" 이라고 하면 해당 파일을 ~/Downloads/spots-reels/final/cut1-final.mp4 로
복사하고 CUT 1 작업 보고서 출력 후 다음 지시 대기.
```

---

## 3. CUT 2 실행 프롬프트 (고인물 등장 — 3개 마이크로 컷)

```
지금부터 CUT 2를 작업한다. CUT 2는 3개 마이크로 컷(2-A, 2-B, 2-C)으로
구성되므로 순서대로 진행한다.

## 마이크로 컷 2-A: 고인물 장비 풀샷

Prompt:
"""
Cinematic low-angle hero shot of a serious veteran Korean bowler in his
50s, wearing a full pro bowling uniform with team logo, wrist support
brace, bowling glove, and tactical belt. He stands confidently next to
his personal bowling ball bag with three custom drilled balls visible.
Slight backlight from overhead lane lights creating a heroic silhouette
edge, dust particles in the air. Slow push-in toward his face, he gives
a small confident smirk. Dimly lit retro Korean bowling alley background,
shallow depth of field, teal-orange cinematic grade, 35mm anamorphic lens,
subtle film grain. Boss-battle entrance energy, MOBA cinematic vibe.
No dialogue, no on-screen text.
"""

Camera Control:
- Movement: Push In
- Intensity: 3
- Vertical: -2 (로우앵글)

저장 파일명: cut2-A-try{N}.mp4
Negative Prompt: (아래 [공통 CUT 2 Negative] 참고)

## 마이크로 컷 2-B: 측면 슬로우 릴리즈

Prompt:
"""
Side profile slow-motion shot of a veteran bowler executing a textbook
4-step approach and release, perfect form, smooth follow-through with
hand high in the air. The ball spins with visible hook rotation as it
travels down the polished lane. Cinematic motion blur on the ball, dust
trail behind it. Dim retro Korean bowling alley, warm yellow lane lights,
teal-orange grade, 35mm anamorphic, shallow depth of field. Confident,
intimidating, professional energy. No on-screen text.
"""

Camera Control:
- Movement: Tracking Right
- Intensity: 2

저장 파일명: cut2-B-try{N}.mp4

## 마이크로 컷 2-C: 핀 폭발 + 주인공 리액션

Prompt:
"""
Dynamic shot of bowling pins exploding violently from a perfect strike,
all 10 pins flying outward with motion blur, lane lights flaring. Quick
cut to a young Korean man in casual streetwear standing at the next lane,
his face frozen with stunned defeated expression, mouth slightly open,
slow zoom on his eyes. Dim retro bowling alley, teal-orange grade,
cinematic 35mm, film grain. Shock and intimidation mood. No on-screen text.
"""

Camera Control:
- Movement: Quick Zoom In
- Intensity: 5

저장 파일명: cut2-C-try{N}.mp4

## 공통 CUT 2 Negative Prompt
"""
no young bowler, no amateur form, no missed shot, no gutter ball,
no casual outfit on the veteran, no smiling crowd, no bright modern arena,
no cartoon, no anime, no text, no watermark, no logo,
no distorted hands, no extra fingers, no female bowler,
no daylight, no outdoor scene, no kids
"""

## 진행 방식
2-A 채택 → 2-B 채택 → 2-C 채택 순서로 진행.
각 마이크로 컷마다 최대 5회 시도.
각 Generate 전 반드시 내 "go" 받기.

CUT 2 전체 완료 후 통합 보고서 출력.
```

---

## 4. CUT 3 실행 프롬프트 (멘탈 붕괴 — 4개 마이크로 컷, 인물 일관성 중요)

```
지금부터 CUT 3을 작업한다. CUT 3는 4개 마이크로 컷이고, **주인공 인물 일관성이
가장 중요한 컷**이다. 다음 추가 규칙을 따른다.

## 추가 규칙 (CUT 3 전용)
- 모든 마이크로 컷은 반드시 **Image-to-Video 모드** 사용
- 베이스 이미지는 ~/Downloads/spots-reels/refs/cut3-protagonist-base.png 사용
  (사용자가 미리 주인공 인물 베이스 이미지 1장을 준비함)
- 만약 베이스 이미지 파일이 없으면 멈추고 보고
- 인물 얼굴이 베이스 이미지와 다르게 생성되면 무조건 재시도 (인물 일관성 우선)

## 마이크로 컷 3-A: 억지웃음 클로즈업

베이스 이미지: cut3-protagonist-base.png 업로드

Prompt:
"""
Extreme close-up of a young Korean man in his 20s, casual streetwear,
forcing an awkward fake smile while standing in a dim retro bowling
alley. His eyes are dead and empty, mouth corners pulled up unnaturally,
slight nervous sweat on forehead. Subtle micro-expression of internal
suffering. Slow push-in toward his face, shallow depth of field, warm
yellow background bokeh, teal-orange cinematic grade, 35mm anamorphic
lens, film grain. Second-hand embarrassment, fake-polite Korean office
energy. No on-screen text.
"""

Camera: Slow Push In, Intensity 2
저장 파일명: cut3-A-try{N}.mp4

## 마이크로 컷 3-B: 배드민턴 스매시 피격

베이스 이미지: cut3-protagonist-base.png 업로드 (다른 베이스 이미지 cut3-B-base.png가 있다면 그걸 우선 사용)

Prompt:
"""
Mid-shot of the same young Korean man on an indoor badminton court,
holding a racket with poor stance. A shuttlecock smashes into his
forehead at high speed with comedic impact, his head snaps back, body
flies backward in slight slow motion. Bright fluorescent gym lighting,
green court floor, teal-orange grade preserved, 35mm anamorphic, film
grain. Comedic painful expression, exaggerated reaction. No on-screen text.
"""

Camera: Static (intensity 0), 셔틀콕 모션이 핵심이므로 Motion Brush 사용:
- 셔틀콕 영역 마스킹 → 라켓 너머에서 주인공 얼굴로 향하는 직선 궤적

저장 파일명: cut3-B-try{N}.mp4

## 마이크로 컷 3-C: 당구 큐 설명 멍한 얼굴

베이스 이미지: cut3-C-base.png (없으면 cut3-protagonist-base.png)

Prompt:
"""
Over-the-shoulder shot of an older Korean billiards veteran enthusiastically
gesturing and explaining cushion angles on a green pool table with chalk
marks and diagrams. The same young Korean man stands across, eyes glazed
over, completely lost expression, slight head tilt of confusion. Dim
billiards hall lighting with hanging lamp over table, teal-orange grade,
35mm anamorphic, shallow depth of field. Brain-melting boredom mood.
No on-screen text.
"""

Camera: Slow Pan Right, Intensity 1
저장 파일명: cut3-C-try{N}.mp4

## 마이크로 컷 3-D: 골프 클럽 설명 영혼탈출

베이스 이미지: cut3-D-base.png (없으면 cut3-protagonist-base.png)

Prompt:
"""
Wide shot of an older Korean golfer on a driving range mat, holding
multiple golf clubs, passionately explaining each one with detailed
gestures. The same young Korean man stands beside him, staring into
the distance with an empty soul-leaving-body expression, slight slump
in posture. Driving range with green netting background, late afternoon
warm light, teal-orange grade, 35mm anamorphic, film grain. Time-stops
boredom energy. No on-screen text.
"""

Camera: Static Wide, Intensity 0
저장 파일명: cut3-D-try{N}.mp4

## 공통 CUT 3 Negative Prompt
"""
no genuine smile, no laughter, no skilled play, no confident posture,
no bright cheerful atmosphere, no anime, no cartoon,
no text, no watermark, no logo, no distorted hands, no extra fingers,
no female protagonist, no different actor across cuts,
no outdoor sports stadium, no professional gear on protagonist
"""

## 진행 방식
3-A → 3-B → 3-C → 3-D 순서.
각 마이크로 컷 최대 7회 시도 허용 (인물 일관성 문제로 시도 횟수 증가).
인물 얼굴이 베이스와 다르면 무조건 재시도.

CUT 3 전체 완료 후 통합 보고서 출력.
```

---

## 5. CUT 4 실행 프롬프트 (해결책 등장 — 배경만 생성)

```
지금부터 CUT 4를 작업한다. CUT 4는 텍스트/UI를 After Effects에서 만들기 때문에
Runway에서는 **배경 영상만** 생성한다.

## 마이크로 컷 4-A + 4-B 통합 생성

Text-to-Video 모드 사용 (Image-to-Video 불필요).

Prompt:
"""
Abstract cinematic shot starting from pure black void. At 0.5 seconds,
a sudden burst of cyan and magenta neon particles explodes outward from
the center of the frame, creating soft light streaks and bokeh dots
that drift slowly outward for the remaining duration. Subtle volumetric
haze, deep dark background, lens flare elements, futuristic sci-fi UI
transition vibe. League of Legends client boot-up energy. Slow camera
push-in toward the particle center throughout. No text, no characters,
no logo.
"""

Negative Prompt:
"""
no text, no letters, no numbers, no logo, no watermark,
no characters, no people, no faces, no UI elements,
no specific recognizable brand, no League of Legends logo,
no realistic objects, no daylight, no nature, no buildings
"""

Camera: Push In, Intensity 2
Duration: 5초
저장 파일명: cut4-bg-try{N}.mp4

## 진행 방식
최대 3회 시도. 채택 후 ~/Downloads/spots-reels/final/cut4-bg.mp4 저장.

After Effects 합성 작업은 사람이 직접 수행 (Claude는 여기까지만).

보고서에 "AE 합성 작업 필요" 명시.
```

---

## 6. CUT 5 실행 프롬프트 (티어 공개 — 배경 1개만)

```
지금부터 CUT 5를 작업한다. CUT 5는 거의 모든 비주얼이 AE 모션그래픽이므로
Runway는 **배경 1개**만 생성한다.

Text-to-Video 모드.

Prompt:
"""
Abstract cinematic loop: dark navy background (#0A0E27) with slowly
drifting cyan and magenta neon particles, subtle horizontal scan lines
moving down the frame like a holographic display, soft volumetric glow,
gentle bokeh, deep parallax depth. Futuristic e-sports interface
atmosphere, calm but powerful, 5 seconds duration. No text, no characters,
no UI elements, no logo.
"""

Negative Prompt:
"""
no text, no UI, no buttons, no charts, no graphs, no people,
no faces, no logo, no watermark, no characters,
no realistic objects, no specific brand,
no League of Legends logo, no Valorant logo
"""

Camera: Static, Intensity 0
Duration: 5초
저장 파일명: cut5-bg-try{N}.mp4

## 진행 방식
최대 3회 시도. 채택 후 ~/Downloads/spots-reels/final/cut5-bg.mp4 저장.

AE에서 티어 카드 / 전적 UI 합성은 사람이 직접 수행.
```

---

## 7. CUT 6 실행 프롬프트 (지역 매칭 — 글로우 오버레이만)

```
지금부터 CUT 6를 작업한다. CUT 6는 지도 베이스 위에 사이버 글로우를 합성하는데,
지도는 사람이 Mapbox에서 따로 캡처하고 Runway는 **글로우 오버레이**만 생성한다.

Text-to-Video 모드.

Prompt:
"""
Abstract cinematic loop: dark navy void with slowly drifting cyan and
magenta neon particles, very subtle horizontal scan lines, faint
volumetric haze, soft bokeh dots floating gently, futuristic interface
ambient atmosphere. Mostly transparent feel, intended as an overlay
layer above a map. 5 seconds duration. No text, no characters,
no map, no UI, no logo.
"""

Negative Prompt:
"""
no text, no map, no streets, no roads, no buildings, no characters,
no faces, no UI elements, no logos, no watermark,
no specific brand, no Google Maps logo
"""

Camera: Static, Intensity 0
Duration: 5초
저장 파일명: cut6-overlay-try{N}.mp4

## 진행 방식
최대 2회 시도. 채택 후 ~/Downloads/spots-reels/final/cut6-overlay.mp4 저장.

지도 캡처와 AE 합성은 사람이 직접 수행.

CUT 6 완료 후 **전체 CUT 1~6 최종 통합 보고서**를 마크다운으로 출력:
- 총 사용 크레딧
- 채택 영상 6개 파일 위치
- 미채택 시도 횟수 합계
- AE 합성 작업 대기 중인 컷 목록 (4, 5, 6)
- 예상 다음 단계 (CUT 7, 8 작업 또는 후처리 시작)
```

---

## 8. 사용 시 주의사항

### 8-1. Computer Use 권한
- claude.ai 의 Computer Use 기능은 현재 제한적 (2026년 5월 기준)
- 브라우저 자동화는 [Browser-Use](https://github.com/browser-use/browser-use) 같은 외부 도구 활용 필요할 수 있음
- 또는 사용자가 직접 클릭하면서 Claude는 "다음 어디 클릭하세요" 라고 코칭하는 방식도 가능

### 8-2. 비용 통제
- 위 프롬프트는 **각 Generate 전 반드시 사용자 승인**을 받도록 설계됨
- 자동 진행 시키고 싶으면 시스템 프롬프트의 "내가 'go' 라고 하기 전에는" 부분을 수정
- **하지만 자동 진행은 권장하지 않음** — 인물 일관성 / 셔틀콕 궤적 등은 사람 눈으로 봐야 판단 가능

### 8-3. Runway UI 변경 대응
Runway 웹사이트 UI는 자주 바뀝니다. Claude가 버튼 못 찾으면:
1. Claude에게 현재 화면 스크린샷 분석 시키기
2. 사용자가 직접 UI 위치 알려주기
3. 시스템 프롬프트에 "UI 못 찾으면 화면 캡처 + 사용자에게 위치 물어보기" 추가

### 8-4. 안전 가드
시스템 프롬프트에 이미 포함되어 있지만 재강조:
- **결제 / 플랜 변경 / 크레딧 구매 금지** — Claude가 임의로 결제 못 하게
- **로그인 정보 입력 금지** — 비밀번호는 절대 Claude가 다루지 않음
- **공개 / 공유 링크 생성 금지** — 마케팅 영상이 미리 유출되면 안 됨

---

## 9. 권장 워크플로

```
1. 사용자: 시스템 프롬프트 붙여넣기
   → Claude: "준비 완료" 응답

2. 사용자: CUT 1 실행 프롬프트 붙여넣기
   → Claude: Runway 접속, Image-to-Video 모드, 프롬프트 입력, 설정 요약
   → Claude: "Generate 하시겠습니까?"
   → 사용자: "go"
   → Claude: Generate 클릭, 대기, 다운로드, 미리보기 URL 제공
   → 사용자: 영상 확인 후 "채택" 또는 "재시도"

3. (CUT 1 채택 후) 사용자: CUT 2 실행 프롬프트 붙여넣기
   → ... 반복

4. CUT 6 완료 후 전체 보고서 받기
5. AE 합성 작업은 사용자가 직접 진행
```

---

## 10. 트러블슈팅

| 상황 | 해결 |
|---|---|
| Claude가 Generate 버튼을 못 찾음 | "Generate" 또는 "생성" 버튼 위치 직접 알려주기 |
| 결과 영상이 자꾸 텍스트가 나옴 | Negative Prompt에 "no text, no captions, no subtitles" 추가 강조 |
| 인물 얼굴이 매 시도마다 바뀜 | Image-to-Video 모드 + Style Reference 활용 + Seed 값 고정 |
| 크레딧 부족 알림 | 멈추고 사용자에게 보고. **자동 결제 절대 금지** |
| Runway가 정책 위반으로 거절 | 프롬프트에서 폭력적/선정적 표현 완화 (예: "smashes into forehead" → "hits with comedic timing") |
| 다운로드 안됨 | 영상 미리보기 URL을 사용자에게 전달, 사용자가 직접 다운로드 |

---

## 11. 향후 확장

- CUT 7, 8 작성 시 이 문서에 추가 섹션 작성
- 영상 자동 채택 (Vision API로 컷 품질 자동 판단) — 고급 활용
- Runway → CapCut/Premiere 자동 임포트 파이프라인 — 최종 자동화

---

**작성일**: 2026-05-24
**관련 문서**:
- [CUT 1](./reels-ad-cut1-runway-prompt.md)
- [CUT 2](./reels-ad-cut2-runway-prompt.md)
- [CUT 3](./reels-ad-cut3-runway-prompt.md)
- [CUT 4](./reels-ad-cut4-runway-prompt.md)
- [CUT 5](./reels-ad-cut5-runway-prompt.md)
- [CUT 6](./reels-ad-cut6-runway-prompt.md)
