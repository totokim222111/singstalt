# 싱스탈트 (Singstalt)

[English](README.md) | **한국어**

AI 에이전트를 위한 라이브 디자인 캔버스입니다. 에이전트가 MCP 도구로 화면을 객체 단위로 하나씩 그려 나가고, 사람은 그 과정을 브라우저에서 실시간으로 지켜봅니다. 결과물은 편집할 수 있는 객체로 남고, HTML과 PowerPoint로 내보낼 수 있습니다.

![에이전트가 웹사이트 화면 6장을 그리는 모습](samples/luma-renewal/preview.gif)

## AI 에이전트로 시작하기

싱스탈트는 AI 에이전트가 직접 설치하고 쓰도록 만들었습니다. Claude Code, Codex, Cursor처럼 명령을 실행하고 MCP를 쓸 수 있는 에이전트라면 무엇이든 됩니다. 아래 프롬프트 가운데 하나를 에이전트에게 붙여 넣고, 꺾쇠(`< >`) 부분만 채우면 됩니다.

**설치하고 연결하기**

```text
싱스탈트(https://github.com/totokim222111/singstalt)를 이 컴퓨터에 설치하고, 너에게 MCP 서버로 연결해 줘.
1. Node.js 24 이상과 Google Chrome이 있는지 확인해. Node.js가 없으면 설치하고, Chrome 설치가 필요하면 먼저 나에게 물어봐.
2. 저장소를 클론하고 `npm install`을 실행한 다음, `npm run check`와 `npm test`를 돌려 봐.
3. `node <클론한 폴더의 절대 경로>/bin/singstalt-mcp.mjs`를 `singstalt`라는 이름의 stdio MCP 서버로 등록해. README의 "에이전트에 직접 연결하기"에서 네 환경에 맞는 방법을 따라 해.
4. 이번 세션에서 새 도구가 보이지 않으면 `node bin/singstalt-call.mjs`로 대신 호출해.
5. `get_guide`를 호출해서 싱스탈트가 어떻게 동작하는지 두 줄로 알려 주고, 문서 목록 주소를 알려 줘.
```

**화면 디자인하기**

```text
싱스탈트로 <어떤 화면인지, 누가 쓰는지> 디자인해 줘.
- 먼저 `get_guide()`를 호출하고 그대로 따라.
- 시안은 <쓸 이미지 도구. 예: GPT Image, 로컬 ComfyUI의 Ming Image 0.2 Design, 또는 이미지 없이 디자인 키트만>으로 만들어. 생성하기 전에 비용을 알려 주고, 시안을 보여 줘서 내가 고르게 해 줘.
- 문서를 만들면 바로 `viewer`와 `live` 주소를 알려 줘. 그리는 과정을 볼 거야.
- 다 끝나면 HTML로 내보내고 경로를 알려 줘.
```

**싱스탈트를 고치거나 기능 더하기**

```text
싱스탈트를 이렇게 바꾸고 싶어: <원하는 것>.
먼저 AGENTS.md를 읽고, 지금의 구조와 코드 스타일을 따라.
바꾼 부분에 맞춰 테스트를 더하거나 고치고, 보고하기 전에 `npm run check`, `npm test`, `npm run test:e2e`를 돌려.
이미 떠 있는 싱스탈트 서버는 끄지 마. 테스트는 빈 포트에 자체 서버를 띄우니 그대로 돌리면 돼.
```

처음 설치한 뒤에는 "싱스탈트로 ○○ 화면 디자인해 줘"라고만 해도 됩니다. 작업 순서는 에이전트가 서버의 안내서를 읽고 따릅니다.

## 동작 방식

1. 에이전트는 이 화면을 쓸 사람이 누구인지, 그 사람이 가장 먼저 보거나 해야 할 일이 무엇인지 정하고, 화면에 넣을 문구를 모두 씁니다.
2. 이미지 모델로 시안을 만듭니다. 화면의 분위기와 미감은 여기서 정해집니다.
3. 시안을 참고해 캔버스에 화면을 그립니다. 구성, 색, 사진은 시안에서 가져오고 정렬, 간격, 글자 크기는 격자와 디자인 키트의 값에 맞춥니다. 시안을 픽셀 단위로 따라 그리지는 않습니다.
4. `check_layout`이 어긋난 정렬, 고르지 않은 간격, 낮은 대비, 너무 작은 글자를 찾아내고, 자동으로 고칠 수 있는 것은 바로 고칩니다. 남은 것은 에이전트가 직접 고치고, 문제가 하나도 남지 않으면 마칩니다.
5. 버튼, 입력칸, 링크에 역할을 붙이고 화면 사이의 이동을 연결합니다.
6. HTML이나 PowerPoint로 내보내고 작업이 끝났다고 알립니다.

에이전트가 보낸 조작은 브라우저에서 하나씩 재생됩니다. 포인터가 움직이고, 도형이 끌려 나오고, 글자가 한 자씩 입력됩니다.

## 화면 구성

![작업 화면. 왼쪽은 시안, 오른쪽은 그리는 중인 캔버스](docs/workspace-side.png)

| 주소 | 화면 |
|---|---|
| `/` | 문서 목록. 카드, 격자, 줄 가운데 하나로 보고, 이름으로 찾거나 정렬합니다. 그리는 중인 문서에는 LIVE가 표시됩니다. 지운 문서는 휴지통(`/trash`)으로 가고, 거기서 되살리거나 완전히 지울 수 있습니다. |
| `/d/<id>` | 작업 화면. 시안과 캔버스를 나란히 보거나, 경계선을 끌어 겹쳐 보거나, 캔버스만 볼 수 있습니다. 프레임이 여러 장이면 한 장씩 또는 전체를 고릅니다. 구조와 속성 패널을 열 수 있고, 아래쪽 과정 기록을 누르면 그 조작 시점으로 돌아갑니다. |
| `/d/<id>/live` | 크게 보기. 캔버스가 창 전체를 채워, 지켜보거나 발표할 때 씁니다. 에이전트가 그리는 동안에는 실시간으로 따라가고, 작업이 끝나면 다시 보기와 재생 속도 조절이 나타납니다. |
| `/d/<id>/play` | 눌러 보기. 버튼, 입력칸, 링크를 직접 써 보고 긴 화면을 스크롤합니다. 노드의 움직임도 재생됩니다. |

![겹쳐 보기. 경계선을 끌어 시안(왼쪽)과 캔버스(오른쪽)를 견주어 봅니다](docs/workspace-overlay.png)

라이브 중이든 다시 보기 중이든, 화면은 에이전트가 지금 그리는 프레임을 따라갑니다. 직접 프레임을 고르거나 화면을 움직이면 따라가기가 멈추고, "따라가기"를 누르면 다시 따라갑니다.

| 키 | 작업 화면에서 하는 일 |
|---|---|
| `1` `2` `3` | 나란히, 겹쳐, 캔버스만 |
| `[` `]` | 구조 패널, 속성 패널 열고 닫기 |
| `,` `.` | 이전 프레임, 다음 프레임 |
| `0` | 화면에 맞추고 다시 에이전트 따라가기 |

에이전트는 작업을 마치면 `set_status({ state: "done" })`으로 알립니다. 끝났다고 알리지 않고 멈추면, 호출이 없는 상태로 10분이 지난 뒤 서버가 문서를 "끝남" 상태로 바꿉니다.

문서를 지우는 일은 사람만 할 수 있습니다. 에이전트에게는 지우기 도구가 없고, 그리는 중인 문서는 휴지통으로 옮길 수 없습니다.

## 샘플

샘플마다 이 캔버스로 만든 문서와, 그 문서를 그리는 과정을 녹화한 영상이 들어 있습니다. LUMA와 온기 베이커리는 샘플용으로 지어낸 이름이고, 사진은 이미지 생성 모델로 만들었습니다.

| 샘플 | 영상 | 문서 | 내보낸 파일 |
|---|---|---|---|
| 브랜드 웹사이트 리뉴얼 6장 (1440×900) | [live.mp4](samples/luma-renewal/live.mp4) | [doc](samples/luma-renewal/doc) | [HTML, PowerPoint](samples/luma-renewal/export) |
| 헤드폰 제품 브로슈어 5장 (1280×720) | [live.mp4](samples/luma-headphones/live.mp4) | [doc](samples/luma-headphones/doc) | [HTML, PowerPoint](samples/luma-headphones/export) |
| 빵집 예약 주문 앱 2장 (390×844). 공개 모델 Ming으로 만든 시안을 바탕으로 그림 | [live.mp4](samples/ongi-bakery/live.mp4) | [doc](samples/ongi-bakery/doc) | [HTML, PowerPoint](samples/ongi-bakery/export) |

![에이전트가 제품 브로슈어 5장을 그리는 모습](samples/luma-headphones/preview.gif)

직접 재생해 보려면 샘플 문서를 내 서버에 설치합니다.

```
npm run samples
npm start
```

문서 목록에서 샘플을 열고, 크게 보기에서 "다시 보기"를 누르면 처음부터 다시 그려집니다.

## 필요한 환경

- Node.js 24 이상
- Google Chrome. 글자 크기 측정, 스크린숏, 내보내기에 씁니다.
- MCP를 지원하는 에이전트. Claude Code, Codex 등 어떤 MCP 클라이언트든 됩니다.
- 시안을 만들 이미지 모델. 싱스탈트는 이미지를 직접 만들지 않습니다. 에이전트가 자기 환경의 이미지 도구로 만든 뒤 `set_sample`로 등록합니다. GPT Image 같은 서비스도 되고, 로컬에서 도는 공개 모델 Ming Image 0.2 Design도 됩니다("시안을 만드는 두 가지 방법" 참고). 이미지 모델이 없으면 갖고 있는 참고 이미지를 등록하거나, 시안 없이 디자인 키트만으로 그릴 수 있습니다.
- 선택: ffmpeg(라이브 화면 녹화), Microsoft PowerPoint(`npm run test:pptx`)

Windows 11에서 개발하고 테스트했습니다.

## 직접 설치하기

```
npm install
npm start
```

`http://127.0.0.1:4610/`에서 문서 목록이 열립니다. 서버는 이 컴퓨터 안(127.0.0.1)에서만 열리고 인증이 없으니, 그대로 외부 네트워크에 공개하지 마세요.

| 환경 변수 | 기본값 | 설명 |
|---|---|---|
| `SINGSTALT_PORT` | `4610` | 포트 |
| `SINGSTALT_DATA` | `data/` | 문서를 저장하는 폴더 |
| `SINGSTALT_LIVE_TIMEOUT` | `600000` | 라이브 중인 문서에 호출이 없을 때, 끝난 것으로 바꾸기까지 기다리는 시간(밀리초) |

### 에이전트에 직접 연결하기

실행 파일 `bin/singstalt-mcp.mjs`는 서버가 떠 있지 않으면 먼저 띄운 뒤 도구를 연결합니다. 서버를 미리 켜 둘 필요가 없습니다.

Claude Code:

```
claude mcp add --transport stdio --scope user singstalt -- node <이 폴더의 경로>/bin/singstalt-mcp.mjs
```

Codex (`config.toml`):

```toml
[mcp_servers.singstalt]
command = "node"
args = ["<이 폴더의 경로>/bin/singstalt-mcp.mjs"]
startup_timeout_sec = 25
```

다른 클라이언트는 같은 명령을 stdio 서버로 등록하거나, 떠 있는 서버의 `http://127.0.0.1:4610/mcp`(Streamable HTTP)에 연결하면 됩니다.

MCP 도구를 불러올 수 없는 에이전트는 명령줄로 호출할 수 있습니다.

```
node bin/singstalt-call.mjs                          # 도구 목록
node bin/singstalt-call.mjs --schema apply_ops       # 도구의 입력 형식
node bin/singstalt-call.mjs screenshot "@args.json" --out shot.png
```

인자는 UTF-8 JSON 파일로 넘깁니다.

## 시안을 만드는 두 가지 방법

| | 문장 프롬프트 | 레이어 프롬프트 (Ming) |
|---|---|---|
| 맞는 모델 | GPT Image 등 | Ming Image 0.2 Design (공개 가중치, 로컬 ComfyUI) |
| 배치 | 내용만 주고 배치는 이미지 모델에 맡김 | 에이전트가 화면을 구획으로 나누고 레이어마다 위치를 정해 줌 |
| 한글 | 대체로 정확함 | 철자가 틀리게 나옴. 위치와 글자 배치만 참고하고, 글자는 에이전트가 직접 입력 |
| 캔버스로 옮길 때 | 시안을 보며 구획을 다시 잡음 | 시안을 만들 때 넘긴 구획 상자를 그대로 씀 |
| 도구 | `compose_sample_prompt` | `compose_sample_prompt({ template: "ming", layers })` |

Ming 방식에서는 에이전트가 프레임마다 구획 상자와 설명을 넘기고, 좌표 변환과 형식 검사는 도구가 맡습니다. 아래가 그렇게 만든 화면입니다. 화면마다 왼쪽이 Ming 시안, 오른쪽이 캔버스에 그린 결과입니다.

![Ming 시안과 그것으로 그린 화면](docs/ming-sample-to-canvas.png)

ComfyUI에 Ming 가중치가 있으면 실행 스크립트로 한 장씩 만들 수 있습니다. 대기열 끝에 한 번만 제출하며, 연결이 끊기면 같은 명령을 다시 실행해 이어서 기다립니다.

```
npm run ming -- --prompt prompt.json --out sample.png --width 880 --height 1904
```

에이전트가 따르는 Ming 사용법은 `get_guide({ topic: "ming" })`에 있습니다.

## 연출: 겹쳐 놓기와 움직임

시안은 평평한 그림 한 장입니다. 돌아가는 레코드판, 스크롤에 반응하는 이미지, 사진 틀을 벗어난 피사체는 그림을 조각으로 떼어 낼 수 있어야 만들 수 있습니다. 그래서 에이전트가 시안을 만들기 전에 미리 계획합니다.

![눌러 보기에서 도는 레코드판. 0.7초 간격의 세 순간](docs/effect-spin.png)

1. 에이전트가 목록에서 연출을 고릅니다(`list_effects`, `get_effect`). 항목마다 어울리는 경우와 피해야 할 경우가 적혀 있습니다.
2. `compose_sample_prompt({ effects: [{ id, target, note }] })`가 시안 프롬프트에 조건을 넣고(도는 물건은 위에서 내려다본 온전한 원으로, 겹치는 것 없이), 따로 만들 조각의 목록과 조각별 프롬프트를 돌려줍니다.
3. 조각은 시안에서 잘라 내거나 투명 배경으로 따로 생성한 뒤 `prepare_part`로 다듬고 검사합니다. 단색 배경을 지우고, 여백을 잘라 가운데에 맞추고, 원이 온전한지, 그림자가 박혀 있지 않은지, 가장자리에 테가 남지 않았는지, 도는 조각에 회전이 보이게 하는 표식이 있는지 확인합니다.
4. 캔버스에는 조각을 image 노드로 쌓고, 움직일 노드에 `motion` 값을 줍니다. 움직임은 눌러 보기(`/d/<id>/play`)와 내보낸 HTML에서 재생됩니다. 작업 화면, 스크린숏, PowerPoint는 멈춘 상태를 보여 주며, 그 상태만으로도 완성된 디자인이어야 합니다.

| 연출 | 반응하는 것 | 내용 |
|---|---|---|
| `breakout` | 없음(겹쳐 놓기) | 사진이나 색 띠의 경계를 넘어 걸친 피사체 |
| `text-behind` | 없음(겹쳐 놓기) | 배경과 피사체 사이에 놓인 제목 |
| `spin` | 시간, 스크롤하면 빨라짐 | 제자리에서 도는 레코드판, 바퀴, 다이얼 |
| `pump` | 시간, 스크롤하면 빨라짐 | 오르내리는 피스톤이나 프레스 |
| `marquee` | 시간, 스크롤 속도와 방향 | 화면을 가로질러 흐르는 문구 띠 |
| `parallax` | 스크롤 위치 | 서로 다른 속도로 움직이는 앞뒤 층 |
| `scrub` | 스크롤 위치 | 스크롤한 만큼 돌거나 옮겨 가거나 커지는 물건 |
| `reveal` | 화면에 들어올 때 | 한 번 열리듯 드러나는 사진 |
| `pointer` | 마우스 위치 | 마우스를 따라 살짝 움직이는 층 |
| `swap` | 마우스 올림, 초점 | 두 번째 사진으로 바뀌는 사진 |
| `compare` | 끌기 | 전후 사진을 나누는 경계선 |

움직임은 `prefers-reduced-motion` 설정을 따르고, 주소에 `?motion=0`을 붙이면 꺼집니다. 일부러 넣지 않은 것: 여러 각도의 스크롤 연속 사진, 3D와 WebGL, 고정 구간과 가로 스크롤, 커서 장식. 에이전트가 따르는 지침은 `get_guide({ topic: "effects" })`에 있습니다.

## 도구

MCP 도구는 38개입니다.

| 분류 | 도구 |
|---|---|
| 시작과 상태 | `get_guide`, `create_document`, `create_frame`, `list_documents`, `set_request`, `set_status` |
| 시안 | `compose_sample_prompt`, `list_prompt_templates`, `detect_sample_frames`, `set_sample` |
| 연출 | `list_effects`, `get_effect`, `prepare_part` |
| 그리기 | `apply_ops`, `wrap_in_stack`, `define_component`, `detach_instance`, `undo` |
| 정렬과 검사 | `align`, `distribute`, `match_size`, `check_layout` |
| 보기 | `get_tree`, `screenshot` |
| 글꼴, 아이콘, 키트 | `list_kits`, `get_kit`, `search_fonts`, `preview_fonts`, `search_icons`, `preview_icons` |
| 시안 측정 | `sample_colors`, `sample_bounds`, `sample_shapes`, `sample_table`, `fit_text`, `compare` |
| 내보내기 | `export_html`, `export_pptx` |

캔버스에는 프레임(자유 배치, 오토 레이아웃), 글자, 사각형, 타원, 선, 이미지, 아이콘, SVG, 부품(버튼, 입력칸, 표, 목록, 탭 등), 컴포넌트를 올릴 수 있습니다. 조작 형식과 속성은 `get_guide({ topic: "nodes" })`에 정리되어 있습니다.

함께 들어 있는 것:

- 글꼴 68종 (한글 22종, 라틴 46종)
- 아이콘 세트 7종, 아이콘 28,165개
- 디자인 키트 5종: `neutral`, `editorial`, `bold`, `soft`, `technical`
- 시안 프롬프트 틀 4종
- 연출 11가지: 시안 단계에서 설계할 수 있는 겹쳐 놓기와 움직임

## 내보내기

- **HTML** (`export_html`): 프레임마다 파일 하나로 나갑니다. 역할을 붙인 요소는 실제로 동작하는 버튼, 입력칸, 링크가 됩니다. 사용한 글꼴 파일과 이미지, 라이선스 목록이 함께 들어갑니다.
- **PowerPoint** (`export_pptx`): 프레임 하나가 슬라이드 한 장이 되고, 글자는 편집할 수 있는 텍스트 상자로 들어갑니다. 캔버스를 거치지 않은 HTML 파일도 `export_pptx({ html, width, height })`로 변환할 수 있습니다.

## 라이브 화면 녹화

```
npm run record -- --source data/<문서 id> --out samples/<이름>
```

문서를 첫 조작부터 새 문서에 다시 그리면서 크게 보기 화면을 녹화합니다. `live.mp4`, `preview.gif`, 다시 그린 문서, 내보낸 파일이 `--out` 폴더에 저장됩니다. ffmpeg가 필요합니다. `--map`으로 바꿀 목록을 넘기면 문구와 이미지를 바꿔 가며 그립니다. 형식은 `scripts/record-live.mjs` 맨 위에 설명되어 있습니다.

## 알아 두면 좋은 점

만들면서 실험해 본 결과와 지금의 한계입니다.

- **시안을 그대로 복제하는 데는 캔버스보다 HTML을 직접 쓰는 쪽이 빠르고 정확했습니다.** 모델 세 개와 시안 세 개로 각각 시험했을 때 모두 그랬습니다. 그래서 싱스탈트는 시안을 참고해 그리고, 정렬은 검사로 보장하는 방향을 택했습니다. 똑같이 옮기는 것이 목적이라면 HTML을 직접 쓰는 편이 낫습니다.
- 캔버스로 그리면 HTML을 직접 쓸 때보다 도구 호출이 3~5배 많습니다. 대신 과정을 볼 수 있고, 결과가 객체로 남고, PowerPoint로도 내보낼 수 있습니다.
- PowerPoint는 그 컴퓨터에 설치된 글꼴만 쓰며, 굵기는 보통과 굵게(600 이상) 두 가지로만 나갑니다.
- 내보낸 HTML은 프레임 크기에 고정된 화면입니다. 반응형 레이아웃과 저장, 계산 같은 실제 동작은 받아 쓰는 프로젝트에서 만들어야 합니다.
- 문서는 조작 기록(`ops.jsonl`)으로 저장됩니다. 화면에 보이는 장면은 이 기록을 처음부터 다시 적용한 결과입니다.

## 폴더 구성

| 폴더 | 내용 |
|---|---|
| `server/` | HTTP, WebSocket, MCP 서버. 에이전트 안내서는 `server/guide/`, 시안 프롬프트 틀은 `server/prompt-templates/` |
| `core/` | 장면 모델과 조작 처리. 서버와 브라우저가 함께 씁니다 |
| `viewer/` | 문서 목록, 작업 화면, 크게 보기, 눌러 보기 |
| `kits/`, `library/` | 디자인 키트, 글꼴과 아이콘 목록 |
| `bin/` | MCP 실행 파일과 명령줄 도구(`singstalt-call.mjs`) |
| `scripts/` | 라이브 녹화, 샘플 설치, Ming 실행, 검사 |
| `docs/` | 이 README에 쓰는 그림 |
| `samples/` | 샘플 문서와 녹화 영상 |
| `test/` | 테스트와 테스트용 자료 |

코드를 직접 고치는 에이전트를 위한 안내는 [AGENTS.md](AGENTS.md)에 있습니다.

## 테스트

```
npm test            # 단위 테스트
npm run check       # 타입 검사
npm run test:e2e    # 서버와 화면 전체 (Chrome 필요)
npm run test:pptx   # 내보낸 파일을 PowerPoint로 열어 확인 (Windows와 PowerPoint 필요)
```

`node scripts/check-clean-copy.mjs`는 Git이 무시하지 않는 파일만 임시 폴더에 복사해, 거기서 설치부터 전체 테스트까지 다시 돌립니다.

## 라이선스

[The Unlicense](LICENSE)입니다. 조건 없이 자유롭게 쓰고, 고치고, 다시 배포하고, 상업적으로 써도 됩니다. 출처를 밝히지 않아도 됩니다. 샘플 문서, 사진, 영상도 마찬가지입니다.

의존성으로 설치되는 글꼴과 아이콘은 이 저장소에 포함되지 않습니다. 글꼴은 Fontsource, Pretendard, Wanted Sans 패키지에서, 아이콘은 Iconify 패키지에서 오며 각자의 라이선스를 따릅니다. 내보낸 폴더에는 사용한 글꼴의 라이선스 목록(`LICENSES.txt`)이 함께 들어갑니다.
