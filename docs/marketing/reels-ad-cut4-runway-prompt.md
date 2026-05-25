# Reels 광고 — CUT 4 Runway 프롬프트 문서

> **목적**: 동네 스포츠 매칭 앱 Reels 광고의 네 번째 컷(6~8초, 해결책 등장)을 Runway Gen-3/Gen-4 + 모션그래픽으로 제작.
> **러닝타임**: 2초
> **사용 모델 권장**: Runway Gen-3 Alpha Turbo + **After Effects / CapCut Motion**
> **이전 컷**: [CUT 3 — 멘탈 붕괴](./reels-ad-cut3-runway-prompt.md)

---

## ⚠️ 중요 — 제작 전략 변경

CUT 4부터는 **실사 영상 비중이 줄고 모션그래픽이 핵심**입니다.
Runway만으로는 "게임 UI 트랜지션 + 네온 텍스트 등장"을 깔끔하게 못 만듭니다.

**권장 워크플로**:
1. Runway로 **배경 베이스 영상** 짧게 생성 (네온 입자, 라이트 스트릭 등)
2. After Effects (또는 CapCut) 에서 **텍스트 / UI / 트랜지션 합성**
3. 사운드 디자인이 영상만큼 중요 (효과음 ≥ 비주얼)

---

## 1. 컷 컨셉 요약

| 항목 | 내용 |
|---|---|
| **장면** | (1) 0.3초 검은 페이드 → (2) "띠링" 효과음과 함께 네온 파티클 폭발 → (3) 게임 UI 텍스트 등장 |
| **감정 톤** | 우울 → **각성** → 기대감 (롤 클라이언트 부팅 느낌) |
| **카메라** | 카메라 무빙 거의 없음, 텍스트가 카메라 쪽으로 푸시되는 느낌 |
| **조명** | 검은 배경 + 시안/마젠타 네온 글로우 |
| **핵심 비주얼 키워드** | 검은 배경, 네온 글로우, 파티클, 게임 UI 텍스트, 롤 승급 트랜지션 |
| **자막(메인)** | "그래서 만든 게" → "스포츠 티어 매칭" |

---

## 2. Runway 메인 프롬프트 (배경 베이스 영상용)

> CUT 4의 텍스트/UI는 After Effects에서 따로 만듭니다.
> Runway는 **배경 입자 / 글로우 / 라이트 스트릭** 만 담당.

### 4-A. 검은 배경 → 네온 파티클 폭발 (6.0~6.5초, 0.5초)

```
Abstract cinematic shot starting from pure black void. At 0.3 seconds,
a sudden burst of cyan and magenta neon particles explodes outward from
the center of the frame, creating soft light streaks and bokeh dots
that drift slowly. Subtle volumetric haze, deep dark background, lens
flare elements, sci-fi UI transition vibe. League of Legends client
boot-up energy. Slow camera push-in toward the particle center. No text,
no characters, no logo.
```

### 4-B. 네온 글로우 배경 유지 (6.5~8.0초, 1.5초)

```
Abstract cinematic loop of slowly drifting cyan and magenta neon
particles on a deep black background, with subtle horizontal light
streaks scanning across the frame like a holographic interface.
Volumetric haze, soft bokeh, gentle parallax depth, futuristic gaming
UI atmosphere. Calm but powerful energy, building anticipation.
No text, no characters, no logo, no UI elements.
```

> **참고**: 4-B는 4-A 끝 프레임을 시드로 Extend 하는 게 가장 자연스러움.

---

## 3. 모션그래픽 합성 가이드 (After Effects / CapCut)

Runway 결과물 위에 다음 요소를 합성합니다.

### 3-1. 트랜지션 타이밍 (총 2초)

| 시점 | 이벤트 |
|---|---|
| 6.00s | CUT 3 끝 화면이 **0.1초 만에 검정으로 페이드** |
| 6.10s | **순간 정적** (0.2초 무음) |
| 6.30s | **"띠링" 효과음** + 네온 파티클 폭발 시작 |
| 6.50s | 텍스트 **"그래서 만든 게"** 페이드 인 (작게, 시안색) |
| 7.00s | 텍스트 사라짐 + 다시 0.1초 정적 |
| 7.10s | **"두둥" 임팩트 효과음** + 메인 텍스트 등장 |
| 7.10s~8.00s | **"스포츠 티어 매칭"** 메인 텍스트 강조 (글리치/푸시인) |

### 3-2. 텍스트 스타일

**서브 텍스트 — "그래서 만든 게"**
```
Font: Pretendard Bold
Size: 화면 너비의 50%
Color: #00E5FF (시안 네온)
Glow: Outer Glow, Cyan, 40%
Stroke: 없음
Position: 화면 중앙 약간 위
Animation: Fade In 0.1s + 살짝 위로 Slide Up 5px
Hold: 0.4s → Fade Out 0.1s
```

**메인 텍스트 — "스포츠 티어 매칭"**
```
Font: Pretendard ExtraBold 또는 Tmoney RoundWind ExtraBold
Size: 화면 너비의 85%
Color: #FFFFFF
Stroke: #FF00B8 (마젠타) 또는 #00E5FF (시안), 6px
Glow: Outer Glow, 가운데서 바깥으로 80% intensity
Position: 화면 중앙
Animation:
  - 0.0s: 글리치(RGB split) 효과로 등장
  - 0.1s: 살짝 푸시 인 (scale 0.9 → 1.0)
  - 0.5s~: 미세하게 펄스 (scale 1.0 ↔ 1.02 반복)
Hold: 0.9s
```

### 3-3. UI 요소 (선택, 더 게임감 살리려면)

- **상단**: 가짜 게임 클라이언트 UI 바 (LOL 클라이언트 모방 — 다만 LOL 로고는 절대 사용 금지)
- **하단**: 가짜 진행바 (로딩 바) — 0.5초 만에 100% 차오름
- **사방 모서리**: 네온 코너 마커 (사이버펑크 HUD 느낌)
- **랜덤 위치**: 0과 1로 구성된 매트릭스 텍스트 짧게 스쳐 지나감

---

## 4. Negative Prompt (Runway 배경 영상용)

```
no text, no letters, no numbers, no logo, no watermark,
no characters, no people, no faces, no UI elements,
no specific recognizable brand, no League of Legends logo,
no realistic objects, no daylight, no nature, no buildings
```

---

## 5. 참고 레퍼런스

- **레퍼런스 영상**: 롤 클라이언트 로딩 화면, 발로란트 부팅 트랜지션, 사이버펑크 2077 메뉴 트랜지션
- **레퍼런스 색감**: 시안 (#00E5FF) + 마젠타 (#FF00B8) — 두 색만 써야 깔끔
- **사운드 레퍼런스**:
  - "띠링": iOS 알림음 / 발로란트 라운드 시작음 / 게임 인터페이스 알림음
  - "두둥": 영화 트레일러 임팩트 (epic boom hit)
  - 배경: 미묘한 EDM 빌드업 시작 (CUT 5에서 드랍됨)

### 5-1. 베이스 이미지 프롬프트 (Image-to-Video용)

```
Abstract cinematic still: pure black background with a central burst
of cyan and magenta neon particles, soft volumetric glow, scattered
bokeh dots, horizontal light streaks, futuristic gaming UI atmosphere,
League of Legends client boot screen vibe, no text, no characters.
```

---

## 6. 시도 횟수 가이드

| 항목 | 시도 횟수 |
|---|---|
| 4-A 네온 폭발 | 3~5회 |
| 4-B 글로우 배경 | 2~3회 (4-A에서 Extend 하면 1회로 충분) |
| **CUT 4 총** | **5~8회** |

> CUT 1~3보다 시도 횟수가 적은 이유: 추상적 비주얼이라 Runway가 잘 만듭니다.
> 대신 **AE 합성 작업 시간이 1~2시간 추가** 됩니다.

---

## 7. 후처리 (전체 통합)

| 단계 | 작업 | 도구 |
|---|---|---|
| 1 | Runway 4-A / 4-B 결과물에서 베스트 컷 채택 | Premiere / CapCut |
| 2 | 4-A → 4-B 자연 연결 (0.1초 디졸브) | 편집 툴 |
| 3 | After Effects 에서 텍스트 2단 등장 합성 ("그래서 만든 게" → "스포츠 티어 매칭") | After Effects |
| 4 | (선택) 사이버 HUD 요소 합성 | AE / CapCut |
| 5 | 효과음 레이어:<br>- 6.10s: 무음 (BGM도 cut)<br>- 6.30s: "띠링"<br>- 7.10s: "두둥" (저음 임팩트) | 편집 툴 |
| 6 | BGM 빌드업 시작 — CUT 5 드랍 준비 | Epidemic Sound |
| 7 | 마지막 0.1초 살짝 어둡게 — CUT 5 진입 준비 | Lumetri |

---

## 8. 비용 예상

| 항목 | 비용 |
|---|---|
| Runway (5~8회 시도) | ~$1.5~2.0 |
| Epidemic Sound 효과음 (기존 구독 가정) | $0 |
| After Effects 작업 시간 | 1~2시간 |
| **CUT 4 총 예상** | **~$2.0 + 1~2h 작업** |

---

## 9. 체크리스트

- [ ] 검은 화면 → 파티클 폭발 전환이 **갑작스럽고 임팩트** 있는가?
- [ ] "띠링" 효과음과 비주얼이 **정확히 싱크**되는가?
- [ ] "스포츠 티어 매칭" 텍스트가 **확실히 게임 UI 느낌**인가?
- [ ] 시안+마젠타 색 조합이 **너무 형광틱하지 않은가**? (적당히 영화같게)
- [ ] CUT 3 끝 (어두운 야외 골프장) → CUT 4 시작 (검정 화면) 전환이 자연스러운가?
- [ ] 전체적으로 **롤 클라이언트 부팅 느낌**이 나는가? (목표 톤)
- [ ] (저작권) 실제 LOL/발로란트 UI 요소를 **그대로 복사하지 않았는가**?

---

## 10. 다음 작업

- [ ] CUT 4 채택 후 → CUT 5 (티어 공개 / 전적검색 UI) 진행
- [ ] CUT 5의 메인 BGM 드랍 타이밍 = CUT 4 마지막 텍스트 페이드아웃 = 8.00초
- [ ] 사이버 HUD 에셋 미리 준비 (CUT 5, 6에서도 재사용)

---

## 11. CUT 4 톤 추가 잠금 기준

CUT 4부터 게임 UI 비주얼이 추가되므로 다음 규칙 확정:

```
- Neon Colors: Cyan (#00E5FF) + Magenta (#FF00B8) 만 사용
- Background: 검은색 (#000000) 또는 매우 어두운 네이비 (#0A0E27)
- Font: Pretendard ExtraBold (한글) / Inter ExtraBold (영문)
- Glow: 시안/마젠타 Outer Glow, 항상 적용
- Transition: 게임 UI 트랜지션 (글리치, 푸시, 디졸브 0.1s 이내)
- 절대 금지: 실제 게임 로고/UI 직접 복사, 형광 그린/오렌지 (롤/발로 색 외)
```

---

**작성일**: 2026-05-24
**관련 컷**: [CUT 1](./reels-ad-cut1-runway-prompt.md) · [CUT 2](./reels-ad-cut2-runway-prompt.md) · [CUT 3](./reels-ad-cut3-runway-prompt.md) · CUT 5 (작성 예정)
