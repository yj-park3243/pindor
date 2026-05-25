# Reels 광고 — CUT 1 Runway 프롬프트 문서

> **목적**: 동네 스포츠 매칭 앱 Reels 광고의 첫 번째 컷(0~1.5초, 오프닝 후킹)을 Runway Gen-3/Gen-4 로 생성하기 위한 프롬프트.
> **러닝타임**: 1.5초 (Runway 최소 단위 5초로 생성 후 편집에서 컷)
> **사용 모델 권장**: Runway Gen-3 Alpha Turbo (또는 Gen-4)

---

## 1. 컷 컨셉 요약

| 항목 | 내용 |
|---|---|
| **장면** | 동네 볼링장. 초보 주인공이 어색한 자세로 공을 던지고 거터(gutter)로 빠짐. |
| **감정 톤** | 불안 → 부끄러움 → 싸한 공기 |
| **카메라** | 슬로우 줌인 (주인공 등 뒤 → 거터로 빠지는 공) |
| **조명** | 볼링장 특유의 어둑한 형광등 + 레인 위 노란빛, 약간 90년대 감성 |
| **핵심 비주얼 키워드** | 어색한 폼, gutter, 등 뒤 뷰, 슬로우 모션 |
| **자막(후처리)** | "동네 스포츠 모임 나갔다가…" (Pretendard ExtraBold, 흰색+검정 외곽선) |

---

## 2. Runway 메인 프롬프트 (영문, 복붙용)

> Runway는 영문 프롬프트에 훨씬 안정적으로 반응합니다. 아래 프롬프트를 그대로 붙여넣으세요.

```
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
```

### 한 줄 요약 버전 (짧게 시도하고 싶을 때)

```
Over-the-shoulder slow-motion shot of a nervous amateur bowler releasing a
ball that drifts into the gutter, dim retro Korean bowling alley, cinematic
35mm, teal-orange grade, shallow depth of field, second-hand embarrassment mood.
```

---

## 3. 카메라 / 스타일 디테일 (Runway "Camera Control" 사용 시)

| 설정 | 값 |
|---|---|
| Camera Movement | **Dolly In** (Slow, intensity 3~4 / 10) |
| Horizontal | 0 |
| Vertical | 살짝 아래 (-1) — 무릎/등 라인이 약간 위로 잡히도록 |
| Roll | 0 |
| Zoom | 약하게 Push (intensity 2~3) |
| Motion Brush | 공(ball) 영역만 좌→우→하단(거터)로 흐르도록 마스킹 |

> Motion Brush를 쓰면 공만 정확히 거터로 빠지게 통제 가능 — 텍스트만으로는 공의 궤적이 제멋대로 나옵니다.

---

## 4. Negative Prompt (피해야 할 요소)

```
no professional bowler, no perfect form, no strike, no pins falling,
no cheering crowd, no bright modern arena, no cartoon, no anime,
no text, no watermark, no logo, no distorted hands, no extra fingers,
no smiling confident face, no daytime, no outdoor scene
```

---

## 5. 참고 레퍼런스 (Image-to-Video 사용 권장)

Runway는 **Image-to-Video 모드**가 Text-to-Video 보다 훨씬 통제력이 좋습니다. 아래 순서로 작업하세요.

1. **레퍼런스 이미지 먼저 생성** (Midjourney / DALL·E / Runway Image)
   - 프롬프트:
     ```
     Cinematic still: over-the-shoulder view of a nervous Korean man in his
     20s in casual clothes, holding a bowling ball, standing at the foul
     line of a dimly lit retro bowling alley, warm yellow lane lights,
     teal-orange color grade, 35mm anamorphic, shallow depth of field,
     film grain, moody, second-hand embarrassment atmosphere.
     ```
2. 마음에 드는 스틸 1장 선택
3. Runway → **Image to Video** → 위 이미지 업로드
4. Prompt 입력란에 **2번 섹션 메인 프롬프트** 붙여넣기
5. Camera Control: Dolly In (3), Zoom (2)
6. Duration: 5초 (편집 시 앞 1.5초만 사용)
7. Generate → 4~6번 시도해서 베스트 컷 채택

---

## 6. 시도 횟수 가이드 & 변형 프롬프트

Runway는 한 번에 완벽한 컷이 안 나옵니다. 최소 **4~6회 시도** 예상.

### 변형 A — 더 어색함 강조
프롬프트 끝에 추가:
```
exaggerated awkward release, stiff arm, ball bounces twice on the lane
before drifting into the gutter
```

### 변형 B — 카메라 다르게
프롬프트 끝에 추가:
```
low angle shot from the side of the lane, ball passing close to camera
into gutter, lens flare from overhead light
```

### 변형 C — 더 슬로우 모션 강조
```
extreme slow motion, 240fps look, ball spinning visibly with motion blur,
dust particles floating in the lane light
```

---

## 7. 후처리 (Runway 결과물 → 최종 컷)

| 단계 | 작업 | 도구 |
|---|---|---|
| 1 | Runway 5초 결과물에서 0~1.5초 구간만 컷 | Premiere / CapCut |
| 2 | 약간의 color grade 보정 (teal/orange 강화) | Lumetri / CapCut Filter |
| 3 | 자막 오버레이: **"동네 스포츠 모임 나갔다가…"** | Premiere Essential Graphics |
| 4 | 효과음: 볼링공 굴러가는 소리(rolling) + 거터 진입 시 "툭" 소리 | Freesound / Epidemic Sound |
| 5 | 마지막 0.3초에 BGM 살짝 다운 → CUT 2 진입 준비 | 편집 툴 오디오 트랙 |

### 자막 스타일
```
Font: Pretendard ExtraBold
Size: 화면 너비의 80%
Color: #FFFFFF
Stroke: #000000, 8px
Position: 화면 하단 1/3 지점
Animation: Fade in 0.1s, Hold 1.0s, Fade out 0.2s
```

---

## 8. 비용 예상 (Runway Gen-3 Alpha Turbo 기준)

| 항목 | 크레딧 |
|---|---|
| 5초 영상 1회 생성 | 25 크레딧 (~$0.25) |
| 예상 시도 횟수 | 4~6회 |
| **CUT 1 총 예상 비용** | **100~150 크레딧 (~$1~1.5)** |

> Standard 플랜 ($15/월, 625크레딧)이면 전체 8개 컷 다 만들고도 남음.

---

## 9. 체크리스트

생성 결과물 채택 전 확인:

- [ ] 주인공이 **뒤 모습 / 옆 모습**인가? (얼굴 정면 안 보여야 자연스러움)
- [ ] 공이 **확실하게 거터로** 빠지는가?
- [ ] 손가락 개수 정상인가? (Runway 단골 이슈)
- [ ] 자막 들어갈 **하단 1/3 공간**이 비어있는가?
- [ ] **첫 1.5초** 안에 "어색함 → 거터" 흐름이 다 보이는가?
- [ ] 색감이 너무 밝지 않은가? (어둑한 톤이어야 CUT 2 고인물 등장과 대비됨)

---

## 10. 다음 작업

- [ ] CUT 1 채택 후 → CUT 2 (고인물 등장) 프롬프트 문서 작성
- [ ] 8개 컷 전부 동일 색감/스타일 유지 위해 **Style Reference 이미지 1장 고정** 필요
- [ ] 자막/효과음 일괄 작업은 8컷 다 생성 후 한번에

---

**작성일**: 2026-05-24
**관련 컷**: CUT 2~8 (별도 문서 예정)
