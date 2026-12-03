# 구조화: 오토 레이아웃, 변수, 컴포넌트

잰 좌표로 올린 화면은 보기에는 맞지만 좌표만 찍힌 그림이다. 글자가 길어지면 넘치고, 내보낸 HTML은 절대 위치투성이가 된다. 배치를 끝낸 뒤 반복되고 정렬된 곳을 구조로 묶는다. 묶기 전과 후의 화면은 같아야 한다.

Figma를 알면 개념이 같다. 속성 이름은 CSS에 가깝다.

| Figma | 싱스탈트 | 내보낸 CSS |
|---|---|---|
| Frame | `frame` | `div` |
| Auto layout (가로·세로) | `layout: "stack"`, `direction: "row" \| "column"` | `display: flex; flex-direction` |
| Item spacing | `gap` | `gap` |
| Padding | `padding` | `padding` |
| 정렬 (주축 / 교차축) | `justify` / `align` | `justify-content` / `align-items` |
| Fixed / Hug / Fill | `sizing: { w, h }`의 `"fixed" \| "hug" \| "fill"` | 고정 크기 / `auto` / `flex: 1`, `align-self: stretch` |
| Constraints | `constraints: { h, v }` | `left` / `right` / `top` / `bottom` |
| Variables | 문서 `tokens`, 값 자리에 `"$이름"` | `var(--이름)` |
| Component / Instance | `define_component` / `type: "instance"` | 같은 클래스 |
| Detach instance | `detach_instance` | |

## 언제 무엇으로 묶나

- **한 줄로 늘어선 것**(내비게이션 링크, 버튼 줄, 지표 줄, 탭): 가로 stack.
- **위아래로 쌓인 것**(제목과 설명, 목록의 행, 폼의 항목): 세로 stack.
- **글자를 감싼 면**(버튼, 태그, 입력): 글자를 자식으로 둔 stack 프레임에 padding을 주고 크기를 hug로 둔다. 글자가 바뀌면 면이 따라 바뀐다.
- **페이지의 큰 구획**: 세로 stack으로 쌓되, 구획 안에서 서로 겹치는 것(사진 위에 놓인 도형 등)이 있는 프레임은 free로 둔다.
- 겹쳐 놓은 것, 일부러 어긋나게 놓은 것은 묶지 않는다.

## 묶는 법

1. `wrap_in_stack({ document, ids })`에 같은 부모의 형제 노드들을 준다. 방향, gap, 교차축 정렬을 현재 위치에서 구해 묶고, 묶은 뒤 자식 위치가 1px 넘게 달라지면 스스로 되돌린다.
2. 묶지 못하면 문서는 그대로이고 잰 값이 돌아온다. 간격 목록이 `[24, 24, 40]`처럼 하나만 다르면, 그 하나가 실수인지 의도인지 네가 판단한다. 실수면 먼저 위치를 고친 뒤 다시 묶고, 의도면 둘로 나눠 묶는다.
3. 안쪽부터 바깥으로 묶는다. 버튼 안의 글자, 버튼 줄, 구획, 페이지 순이다.
4. 묶은 뒤 크기 방식을 정한다. 남는 폭을 나눠 가져야 하는 자식은 `fill`, 내용만큼만 차지하면 `hug`, 사진처럼 정해진 크기면 `fixed`.
5. free 프레임에 남긴 자식에는 `constraints`를 준다. 오른쪽 끝에 붙은 버튼은 `h: "right"`, 폭을 따라 늘어나는 선은 `h: "stretch"`.

## 변수

같은 색과 같은 간격이 세 번 이상 나오면 변수로 바꾼다. 키트로 만든 문서에는 색(`$page`, `$ink`, `$muted`, `$line`, `$accent`)과 숫자(`$radiusControl`, `$gap`)가 이미 들어 있다. 시안에서 잰 값이 키트 값과 거의 같으면 변수를 쓴다. 나중에 사용자가 "강조색을 바꿔 달라"고 하면 `tokens` 조작 하나로 끝난다.

## 부품과 컴포넌트

- 흔한 것은 `part`로 올린다: `button`, `input`, `switch`, `tabs`, `table`, `bar-chart`, `line-chart`, `status-bar`, `tab-bar`, `phone-frame`. 조작 하나로 올라가고, 올린 뒤에는 보통 노드라 낱개로 고칠 수 있다. 시안의 모습과 다르면 올린 뒤 색, 모서리, 글자를 고친다.
- 화면 안에서 같은 모양이 되풀이되면(목록의 행, 카드) 하나를 제대로 만든 뒤 `define_component`로 등록하고 나머지는 인스턴스로 올린다. 바뀌는 글자와 그림은 `props`로 뺀다.
- 정의를 고치면 인스턴스가 모두 바뀐다. 하나만 다르게 해야 하면 `overrides`로, 구조가 다르면 `detach_instance`로 푼다.

## 확인

구조화 뒤에 `compare`를 다시 돌린다. 구조화 전보다 불일치가 늘었으면 어디서 움직였는지 `nodes`로 찾아 고친다. 마지막으로 글자 하나를 두 배 길이로 바꿔 보고 `warnings`에 넘침이 없는지 본 뒤 `undo`로 되돌린다. 넘치면 그 면이 hug가 아니거나 부모가 고정 폭인 것이다.

## 정렬 명령과 검사

좌표를 다시 계산해서 넣지 않는다. 명령으로 맞춘다.

- `align({ ids, edge, to })`: 왼쪽, 오른쪽, 위, 아래, 가로 가운데, 세로 가운데. `to`는 고른 것들끼리(`"selection"`), 부모(`"parent"`), 또는 기준 노드.
- `distribute({ ids, axis, gap })`: 간격을 고르게. `gap`을 주면 그 간격으로.
- `match_size({ ids, w, h })`: 너비나 높이를 가장 흔한 값으로.
- 자유 배치된 글자는 `by: "ink"`로 보이는 획 기준으로 맞출 수 있다. 크기가 다른 글자들의 왼쪽을 맞출 때, 면 위에 따로 올린 글자를 가운데 놓을 때 쓴다.
- 묶음(stack) 안의 노드에는 정렬 명령을 쓸 수 없다. 묶음 안에서는 묶음의 `align`과 `justify`로 맞춘다. 버튼은 `part: "button"`으로 올리면 글자가 가운데 온다.
- 격자에 맞출 때는 문서의 격자 값을 먼저 본다(`get_tree`의 루트 프레임). 열 너비가 정수가 아니면 `col`, `span`으로 놓은 것이 4px 단위로 반올림된다.
- `check_layout({ document, frame, fix: true })`: 1~3px 어긋난 변, 고르지 않은 간격, 좌우나 상하가 다른 여백, 비슷한데 다른 크기, 격자에서 벗어난 것, 변수와 거의 같은 색을 찾아 고친다. 글자 크기가 여섯 가지 이상이거나 1px 차이인 두 크기가 섞여 있으면 알려 준다(이건 네가 정리한다).
- 일부러 다르게 둔 것은 그 노드에 `layoutIgnore: ["near_edge"]`처럼 주어 검사에서 뺀다. 남발하지 않는다.

그 밖에 쓸 수 있는 것: `rotation`(세로 글자는 `-90`), 그라데이션 채움(`fill: { type: "linear", angle, stops }`), 문서의 격자 단위(`unit` 1, 2, 4, 8).

## 역할, 상태, 이동

보이는 모양과 별개로, 그 노드가 무엇인지를 붙인다. 내보낸 HTML과 눌러 보기 화면이 이 정보로 동작한다.

| 붙이는 것 | 값 | 내보낸 HTML |
|---|---|---|
| `role` | `button`, `link`, `input`, `textarea`, `checkbox`, `switch`, `tablist`, `tab`, `nav`, `heading`(`level` 1~6), `list`, `listitem`, `img` | `<button>`, `<a>`, `<input>`, `<h1>`~`<h6>`, `<nav>`, `<img alt>` 등 |
| 이름 | 보이는 글자가 없으면 `label`, 그림이면 `alt` | 접근성 이름 |
| 입력칸 | `placeholder`, `value`, `inputType` | 실제로 입력된다 |
| `link` | `{ frame }` 또는 `{ url }` | 프레임 사이의 링크, 웹 링크 |
| `states` | `hover`, `pressed`, `focus`, `disabled`, `checked`, `selected`마다 바꿀 `fill`, `stroke`, `color`, `opacity` | `:hover`, `:active`, `:focus-visible` 등 |

- 화면의 제목에는 `heading`과 `level`을 준다. 화면마다 1단계는 하나다.
- 누르는 것마다 `focus` 모양을 따로 만들 필요는 없다. 주지 않으면 2px 외곽선이 기본으로 보인다.
- 상태에 따라 자식의 모양도 바꾸려면 그 상태 안에 `"child:<자식의 name>"`을 넣는다. 바로 아래 자식만 된다.
  `"states": { "selected": { "fill": "$accent", "child:시각": { "color": "#FFFFFF" } } }`
- `link`는 갈 화면이 있을 때만 건다. 화면이 두세 장뿐이라 주 행동의 다음 화면이 없으면 걸지 않는다.
- 역할을 하나도 붙이지 않으면 내보낸 HTML은 보이기만 하는 화면이다.
