# Ming Image 0.2 Design으로 시안 뽑기

네 환경의 이미지 도구가 Ming Image 0.2 Design일 때 읽는다. 공개 가중치 모델이고 로컬 ComfyUI 등에서 돈다. 문장 프롬프트도 받지만, **화면을 레이어 목록으로 적은 JSON**을 줄 때 가장 잘 그린다. 피그마의 레이어 패널을 글로 옮긴 것과 같다.

다른 이미지 모델과 다른 점은 둘이다.

- **배치를 네가 정한다.** 다른 모델에는 내용만 주고 배치를 맡기지만, Ming에는 레이어마다 위치를 준다. 그래서 시안을 뽑기 전에 구획을 먼저 나눈다. 그 구획은 6단계에서 캔버스에 그대로 쓴다.
- **한글은 철자가 틀리게 그려진다.** 글자 수, 줄 길이, 굵기, 한글 조판의 느낌은 실제와 같게 나온다. 시안의 글자는 자리 표시로 보고, 캔버스에는 네가 text 노드로 정확한 문구를 넣는다.

## 순서

1. 시작 지침의 1~3단계는 그대로 한다(누가 쓰는 화면인지, 문구, 키트와 아트 디렉션).
2. 프레임마다 구획을 나눈다. 격자의 열과 키트의 간격에 맞춰 px 상자로 적는다. 배경부터 맨 위에 얹히는 것까지, 뒤에서 앞으로 적는다.
3. 구획마다 보이는 것을 영어로 설명한다. 문구는 2단계에서 확정한 한국어 그대로 큰따옴표 안에 넣는다.
   - 사용자가 시안의 글을 읽고 골라야 하면 문구를 영어로 옮겨 넣는다. 영어는 대부분 정확하게 그려진다. 줄 수와 길이를 한국어와 비슷하게 맞추고, 통화 기호는 `KRW 9,900`처럼 글자로 쓴다(₩는 틀리게 그려진다).
4. `compose_sample_prompt({ template: "ming", kit, frames, product, concept, layers })`. 도구가 상자를 0~1 좌표로 바꾸고 아래 형식의 JSON을 프레임마다 하나씩 돌려준다. 형식이 틀리면 어느 레이어가 왜 틀렸는지 알려 준다.
   ```json
   { "layers": { "메인": [
     { "name": "배경", "box": { "x": 0, "y": 0, "w": 1440, "h": 900 },
       "description": "Solid cool off-white page background, completely flat.",
       "relation": "Sits behind every other element.", "colors": ["$page"] },
     { "name": "제목", "box": { "x": 48, "y": 160, "w": 648, "h": 200 },
       "description": "Very large, heavy headline on two lines in near-black green: \"이번 달 원두는\" on the first line and \"로스터가 고릅니다\" on the second line.",
       "relation": "Left-aligned to the page margin; the largest element on the page.", "colors": ["$ink"] }
   ] } }
   ```
5. 응답의 `prompts[].prompt` 문자열을 고치지 않고 그대로 프롬프트로 넣어 프레임마다 한 장씩 뽑는다. 크기는 `prompts[].width`와 `height`, 설정은 `settings`(12스텝, CFG 1)다.
6. 검수한다. 볼 것은 구성과 위계다: 가장 먼저 보여야 할 것이 가장 크게 보이는가, 구획이 요청한 자리에 있는가, 사진과 색이 아트 디렉션에 맞는가. **글자의 철자는 보지 않는다.** 사용자에게 보여 줄 때는 시안의 한글 철자가 틀리게 보인다는 것을 한 번 알린다.
7. `set_sample({ document, frame, path })`로 프레임마다 등록하고 짓는다. Ming 시안은 한 장이 프레임 하나 전체이므로 `detect_sample_frames`는 쓰지 않는다. 구획 상자는 4에서 넘긴 것을 그대로 쓴다. 그 안의 글자 크기와 굵기, 사진, 색은 시안에서 가져온다.

## 레이어를 나누는 단위

레이어 하나는 "한 번에 집어 옮길 수 있는 보이는 덩어리"다. 배치가 유지되는 가장 적은 수로 나눈다. 화면 하나에 8~12개가 보통이다.

- 배경, 내비게이션 한 줄, 제목 덩어리, 문단, 행동 줄(버튼과 그 옆 링크), 사진 한 장, 카드 한 장, 띠 하나, 하단 탭 막대
- 표: 머리줄이 한 레이어, 본문의 행마다 한 레이어. 값마다 어느 열의 값인지 붙여 적는다(`Frames column: "6". Size column: "1440×900".`). 값만 순서대로 늘어놓으면 칸이 밀린다. 행의 바탕색도 적는다(적지 않으면 어두운 화면에 흰 줄이 그려지기도 한다). 작은 표는 모든 칸을 적는다는 조건으로 한 레이어로 묶을 수 있다
  - 그래도 머리줄이 한 칸 밀리거나 행이 하나 더 그려질 수 있다. 표는 줄의 높이, 열의 수, 굵기 같은 모양만 가져오고 값은 네 문구에서 가져온다
- 카드가 여럿이면 카드마다 한 레이어이고, 몇째 행 몇째 열인지 적는다
- 두지 않는 것: 보이지 않는 묶음, 안내선, 빈 레이어, 같은 것을 다시 요약한 레이어. 한 요소는 한 레이어에만 속한다
- 일부러 비워 둘 넓은 자리가 있으면 배경 레이어의 `description`에 적는다(`The area below the action row is left empty.`). 적지 않은 빈 자리에는 모델이 무언가를 지어 그리기도 한다

## `description`을 쓰는 법

- 실제로 보이는 것을 적는다: 형상, 크기의 정도(very large, small), 굵기, 줄 수, 정렬, 색, 재질.
- 화면에 보여야 할 문구는 큰따옴표로 한 번만, 끊지 않고 적는다: `bold wordmark "브루레터"`.
- 같은 문구를 다른 레이어에 다시 적지 않는다. 두 번 적으면 두 번 그려진다. 화면에 실제로 두 번 나와야 하는 문구라면 두 번 적고 `duplicate_text` 경고는 넘어간다.
- 줄을 나눌 곳을 정했으면 줄마다 따로 적는다: `"이번 달 원두는" on the first line and "로스터가 고릅니다" on the second line`.
- "other text", "etc."처럼 뭉뚱그리지 않는다. 그릴 문구를 전부 적는다.
- 짧은 문구가 정확하게 그려진다. 긴 문단은 낱말이 되풀이되기도 한다.
- 사진은 피사체, 시점, 빛, 가장자리(직각인지 둥근지)를 적고 `No text inside the photograph.`를 붙인다.

## `relation`을 쓰는 법

무엇 안에 있는지, 무엇과 정렬되는지, 무엇 위에 얹히는지만 적는다. 문구를 따옴표로 적지 않고 "the headline", "the action row"처럼 역할로 부른다.

- `Sits below the paragraph and shares the headline's left edge.`
- `Sits inside the dark band at the right; its right edge aligns with the right edge of the large photograph.`

사진 위에 글자를 얹는 디자인이면 사진 레이어 다음에 글자 레이어를 적고, 어디에 얹히는지를 여기에 적는다.

## 도구가 만들어 주는 것

`canvas_settings`는 도구가 채운다. `image_style`에는 화면 전체를 채우는 평면 정면 UI 시안이라는 것과 네가 준 `concept`, `notes`가 들어가고, `ambient_lighting`에는 화면이 고르게 밝다는 것과 `imagery`가 들어간다.

- **`concept`와 `notes`는 영어로, 눈에 보이는 모습만 적는다**: 색의 온도, 면과 선, 글자의 성격(`a soft rounded sans for headings`), 사진의 분위기. 제품 설명, 문구, 글꼴 이름, 격자 수치를 넣지 않는다. 여기에 적은 글은 화면의 빈 자리에 글자로 그려질 수 있다.
- `concept`와 `notes`는 모든 프레임의 프롬프트에 똑같이 들어간다. 한 화면에만 해당하는 이야기("홈 화면에서는 시각을 가장 크게")는 그 화면의 레이어 `description`에 적는다.
- `imagery`에는 사진 속의 빛만 적는다(`Inside photographs: hard morning sunlight with crisp shadows.`).
- 키트의 글꼴과 격자는 프롬프트에 들어가지 않는다. 글자의 성격은 `concept`와 각 레이어의 `description`에 적고, 격자는 네가 넘기는 구획 상자에 이미 들어 있다.

결과 형식은 이렇다. 직접 고칠 일은 없지만 무엇이 나가는지 알아 둔다.

```json
{
  "canvas_settings": { "aspect_ratio": "8:5, 1536 × 960 px", "ambient_lighting": "…", "image_style": "…" },
  "layers": [
    { "description": "…", "coordinates": "cx: 0.500, cy: 0.500, w: 1.000, h: 1.000",
      "hierarchy_and_relation": "…", "color_specs": ["#F3F4F0"] }
  ]
}
```

## 뽑은 뒤

- 좌표는 대체로 지켜지지만 몇 px씩 어긋난다. 캔버스에서는 시안을 재지 말고 네가 넘긴 구획 상자를 쓴다.
- 글자의 철자, 통화 기호, 긴 문단의 낱말은 믿지 않는다.
- 사진은 시안에서 잘라 쓴다(`fromSample`). 사진 위에 글자가 얹혀 있으면 그 사진만 따로 뽑는다. 사진 레이어의 `description`을 문장 프롬프트로 넣으면 된다.
- 마음에 들지 않으면 시드만 바꿔 다시 뽑거나, 구획과 설명을 고쳐 `compose_sample_prompt`부터 다시 한다.
