# Reels 광고 — CUT 2 Runway 프롬프트 문서

> **목적**: 동네 스포츠 매칭 앱 Reels 광고의 두 번째 컷(1.5~4초, 고인물 등장)을 Runway Gen-3/Gen-4 로 생성하기 위한 프롬프트.
> **러닝타임**: 2.5초 (Runway 최소 단위 5초로 생성 후 편집에서 컷)
> **사용 모델 권장**: Runway Gen-3 Alpha Turbo (또는 Gen-4)
> **이전 컷**: [CUT 1 — 오프닝 후킹](./reels-ad-cut1-runway-prompt.md)

---

## 1. 컷 컨셉 요약

| 항목 | 내용 |
|---|---|
| **장면** | 같은 볼링장. 풀세팅 장비를 갖춘 고인물 아저씨가 등장해 완벽한 폼으로 스트라이크. |
| **감정 톤** | 위압감 → 압도 → 주인공의 좌절 (롤 보스전 등장 컷씬 느낌) |
| **카메라** | (1) 고인물 장비 풀샷 → (2) 측면 슬로우 폼 → (3) 핀 터지는 정면샷 |
| **조명** | 고인물에게 약간 영웅적 백라이트, 핀 폭발 시 노란빛 폭발감 |
| **핵심 비주얼 키워드** | 풀세팅 장비, 손목 보호대, 마이볼, 완벽한 폼, 스트라이크 |
| **자막(후처리)** | "평균 경력 15년" → "왜 뉴비만 맞아야 함?" |

---

## 2. Runway 메인 프롬프트 (영문, 복붙용)

> CUT 2는 **3개 마이크로 컷**으로 구성됩니다. 각각 따로 생성한 뒤 편집에서 이어 붙이세요.

### 2-A. 고인물 장비 풀샷 (1.5~2.2초, 0.7초)

```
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
```

### 2-B. 측면 슬로우 릴리즈 폼 (2.2~3.2초, 1.0초)

```
Side profile slow-motion shot of a veteran bowler executing a textbook
4-step approach and release, perfect form, smooth follow-through with
hand high in the air. The ball spins with visible hook rotation as it
travels down the polished lane. Cinematic motion blur on the ball, dust
trail behind it. Dim retro Korean bowling alley, warm yellow lane lights,
teal-orange grade, 35mm anamorphic, shallow depth of field. Confident,
intimidating, professional energy. No on-screen text.
```

### 2-C. 핀 폭발 + 주인공 리액션 (3.2~4.0초, 0.8초)

```
Dynamic shot of bowling pins exploding violently from a perfect strike,
all 10 pins flying outward with motion blur, lane lights flaring. Quick
cut to a young Korean man in casual streetwear standing at the next lane,
his face frozen with stunned defeated expression, mouth slightly open,
slow zoom on his eyes. Dim retro bowling alley, teal-orange grade,
cinematic 35mm, film grain. Shock and intimidation mood. No on-screen text.
```

---

## 3. 카메라 / 스타일 디테일 (Runway "Camera Control" 사용 시)

| 마이크로 컷 | Camera Movement | Intensity | 추가 설정 |
|---|---|---|---|
| 2-A 풀샷 | **Push In** (Low angle) | 3 | Vertical -2 (로우앵글) |
| 2-B 릴리즈 | **Tracking Right** | 2 | 측면 따라가는 느낌 |
| 2-C 핀 폭발 | **Quick Zoom In** | 5 | 강한 줌으로 임팩트 |

> Motion Brush 활용 포인트:
> - 2-B: 볼링공만 마스킹 → 일직선 + 마지막 살짝 휘는 궤적
> - 2-C: 핀 영역 마스킹 → 폭발 방향 외곽으로 분산

---

## 4. Negative Prompt (피해야 할 요소)

```
no young bowler, no amateur form, no missed shot, no gutter ball,
no casual outfit on the veteran, no smiling crowd, no bright modern arena,
no cartoon, no anime, no text, no watermark, no logo,
no distorted hands, no extra fingers, no female bowler,
no daylight, no outdoor scene, no kids
```

---

## 5. 참고 레퍼런스 (Image-to-Video 사용 권장)

### 2-A 베이스 이미지 프롬프트
```
Cinematic still: low-angle hero shot of a serious Korean veteran bowler
in his 50s, full pro uniform with team logo, wrist brace, bowling glove,
three custom drilled bowling balls in a pro bag beside him, confident
smirk, dim retro bowling alley, teal-orange grade, heroic backlight,
35mm anamorphic, shallow depth of field, film grain.
```

### 2-B 베이스 이미지 프롬프트
```
Cinematic still: side profile of a veteran bowler in textbook release
follow-through pose, hand high in the air, ball mid-spin on the lane,
dim retro Korean bowling alley, warm lane lights, teal-orange grade,
35mm anamorphic, motion blur on ball, shallow depth of field.
```

### 2-C 베이스 이미지 프롬프트
```
Cinematic still: bowling pins exploding outward from a strike, all 10
pins mid-air with motion blur, lane light flare, dim retro bowling
alley background, teal-orange grade, 35mm anamorphic, dramatic.
```

> **중요**: 3개 마이크로 컷 모두 **CUT 1과 같은 스타일 키워드**(dim retro Korean bowling alley, teal-orange grade, 35mm anamorphic, film grain)를 반드시 포함해야 톤 일관성이 유지됩니다.

---

## 6. 시도 횟수 가이드 & 변형 프롬프트

마이크로 컷이 3개라 **총 시도 12~18회** 예상.

### 변형 A — 더 위압감 강조 (2-A)
프롬프트 끝에 추가:
```
intimidating boss entrance, slow walk toward camera, other bowlers in
background turning to look at him
```

### 변형 B — 핀 폭발 더 과장 (2-C)
프롬프트 끝에 추가:
```
explosive impact, debris flying, slight lens shake, dramatic side lighting
flash, sparks
```

### 변형 C — 주인공 리액션 더 코믹하게 (2-C 후반)
프롬프트 끝에 추가:
```
exaggerated jaw-drop expression, slight comedic timing, eyes wide,
slow blink
```

---

## 7. 후처리 (Runway 결과물 → 최종 컷)

| 단계 | 작업 | 도구 |
|---|---|---|
| 1 | 2-A / 2-B / 2-C 각각 5초 생성물에서 핵심 구간만 컷 | Premiere / CapCut |
| 2 | 3개 마이크로 컷을 0.7s / 1.0s / 0.8s로 이어 붙임 | 편집 툴 |
| 3 | 2-A 끝 ~ 2-B 시작에 **하드컷 + "쾅" 효과음** | 편집 툴 |
| 4 | 2-C 핀 폭발 순간에 **0.1초 화이트 플래시** | Lumetri / CapCut Effect |
| 5 | 자막 오버레이 타이밍:<br>- 2-A 후반: **"평균 경력 15년"**<br>- 2-C 후반: **"왜 뉴비만 맞아야 함?"** | Essential Graphics |
| 6 | BGM: 보스전 BGM (예: 롤 챔피언 등장 BGM 느낌의 EDM 빌드업) | Epidemic Sound |
| 7 | 핀 폭발 효과음 + 살짝의 베이스 드랍 | Freesound |

### 자막 스타일 (CUT 1과 동일 유지)
```
Font: Pretendard ExtraBold
Size: 화면 너비의 80%
Color: #FFFFFF
Stroke: #000000, 8px
Position: 화면 하단 1/3 지점
Animation: 빠르게 Pop in (0.05s), Hold 0.7s, Cut out
```

---

## 8. 비용 예상 (Runway Gen-3 Alpha Turbo 기준)

| 항목 | 크레딧 |
|---|---|
| 5초 영상 1회 생성 | 25 크레딧 (~$0.25) |
| 마이크로 컷 3개 × 평균 5회 시도 | 15회 |
| **CUT 2 총 예상 비용** | **375 크레딧 (~$3.75)** |

---

## 9. 체크리스트

생성 결과물 채택 전 확인:

- [ ] 2-A: 고인물이 **확실히 프로 같아 보이는가**? (장비, 자세, 표정)
- [ ] 2-A: 얼굴이 너무 늙거나 너무 젊지 않은가? (40~50대 느낌)
- [ ] 2-B: 폼이 **자연스럽고 일관된가**? (어색한 동작 없음)
- [ ] 2-B: 손가락 개수 정상인가? (Runway 단골 이슈)
- [ ] 2-C: 핀이 **모두 쓰러지는** 스트라이크인가? (몇 개 남아있으면 NG)
- [ ] 2-C: 주인공 리액션이 **충분히 좌절적**인가?
- [ ] CUT 1과 **색감/조명 톤이 일치**하는가? (가장 중요)
- [ ] 자막 들어갈 **하단 1/3 공간** 비어있는가?

---

## 10. 다음 작업

- [ ] CUT 2 채택 후 → [CUT 3 (멘탈 붕괴)](./reels-ad-cut3-runway-prompt.md) 진행
- [ ] 보스전 BGM 셀렉 (CUT 4 해결책 등장 BGM과 대비되도록)
- [ ] 핀 폭발 효과음 라이브러리 후보 3개 픽

---

**작성일**: 2026-05-24
**관련 컷**: [CUT 1](./reels-ad-cut1-runway-prompt.md) · CUT 3 (작성 예정)
