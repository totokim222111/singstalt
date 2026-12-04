# 싱스탈트 (Singstalt)

에이전트가 MCP 도구로 화면을 그리고, 사람은 브라우저에서 그 과정을 실시간으로 보는 디자인 캔버스입니다. 결과는 고칠 수 있는 객체로 남고, HTML과 PowerPoint로 내보낼 수 있습니다.

![에이전트가 사이트 화면 6장을 그리는 라이브 화면](samples/luma-renewal/preview.gif)

A live design canvas for AI agents. An agent draws screens object by object through MCP tools while people watch in the browser; the result stays editable and exports to HTML and PowerPoint. The documentation below is in Korean.

## 어떻게 일하나

1. 에이전트가 누가 쓰는 어떤 화면인지와 들어갈 문구를 먼저 정합니다.
2. 이미지 모델로 시안을 뽑습니다. 미감은 여기서 옵니다.
3. 시안을 참고해 캔버스에 짓습니다. 구성, 색, 사진은 시안에서 가져오고, 정렬과 간격과 글자 크기는 격자와 디자인 키트의 값으로 맞춥니다. 시안을 픽셀 단위로 베끼지 않습니다.
4. `check_layout`으로 어긋난 정렬, 간격, 낮은 대비, 작은 글자를 찾아 고칩니다. 남은 것이 0이면 끝입니다.
5. 버튼, 입력칸, 링크에 역할을 붙이고 화면 사이 이동을 겁니다.
6. HTML이나 PowerPoint로 내보냅니다.

사람은 이 과정을 브라우저에서 봅니다. 에이전트가 보낸 조작이 하나씩 재생되어 커서가 움직이고, 도형이 끌려 그려지고, 글자가 쳐집니다.

## 샘플

샘플은 모두 이 캔버스로 만든 문서와, 그리는 과정을 녹화한 영상입니다. LUMA와 온기 베이커리는 샘플을 위해 지어낸 이름이고, 사진은 이미지 생성 모델로 만들었습니다.

| 샘플 | 영상 | 문서 | 내보낸 결과 |
|---|---|---|---|
| 브랜드 사이트 리뉴얼 6장 (1440×900) | [live.mp4](samples/luma-renewal/live.mp4) | [doc](samples/luma-renewal/doc) | [HTML, PowerPoint](samples/luma-renewal/export) |
| 헤드폰 제품 브로셔 5장 (1280×720) | [live.mp4](samples/luma-headphones/live.mp4) | [doc](samples/luma-headphones/doc) | [HTML, PowerPoint](samples/luma-headphones/export) |
| 빵집 예약 주문 앱 2장 (390×844), 공개 모델 Ming으로 뽑은 시안에서 지음 | [live.mp4](samples/ongi-bakery/live.mp4) | [doc](samples/ongi-bakery/doc) | [HTML, PowerPoint](samples/ongi-bakery/export) |

![에이전트가 제품 브로셔 5장을 그리는 라이브 화면](samples/luma-headphones/preview.gif)

직접 돌려 보려면 샘플 문서를 내 서버에 넣습니다.

```
npm run samples
npm start
```

문서 목록에서 샘플을 열고 "캔버스만 보기"에서 다시 보기를 누르면 처음부터 그려집니다.

## 필요한 것

- Node.js 24 이상
- Chrome (글자 재기, 스크린샷, 내보내기에 씁니다)
- MCP를 쓰는 에이전트 하나. Claude Code, Codex, 그 밖의 MCP 클라이언트 어느 것이든 됩니다.
- 시안을 만들 이미지 모델. 싱스탈트는 이미지를 만들지 않습니다. 에이전트가 자기 환경의 이미지 도구로 만들어 `set_sample`로 등록합니다. GPT Image 같은 서비스도 되고, 로컬에서 도는 공개 모델 Ming Image 0.2 Design도 됩니다(아래 "시안을 뽑는 두 가지 방식"). 이미지 모델이 없으면 사람이 가져온 참고 이미지를 등록하거나 시안 없이 디자인 키트만으로 지을 수 있습니다.
- 선택: ffmpeg (라이브 화면 녹화), Microsoft PowerPoint (`npm run test:pptx`)

Windows 11에서 만들고 시험했습니다.

## 시작

```
npm install
npm start
```

`http://127.0.0.1:4610/`에 문서 목록이 열립니다. 서버는 이 PC 안(127.0.0.1)에서만 열리고 인증이 없으므로 외부에 그대로 열지 않습니다.

| 환경 변수 | 기본값 | 뜻 |
|---|---|---|
| `SINGSTALT_PORT` | `4610` | 포트 |
| `SINGSTALT_DATA` | `data/` | 문서가 저장되는 폴더 |
| `SINGSTALT_LIVE_TIMEOUT` | `600000` | 라이브 중인 문서에 호출이 없을 때 끝난 것으로 바꾸기까지의 시간(밀리초) |

### 에이전트에 연결하기

실행기 `bin/singstalt-mcp.mjs`는 서버가 떠 있지 않으면 띄우고 도구를 이어 줍니다. 서버를 미리 띄울 필요가 없습니다.

Claude Code:

```
claude mcp add --transport stdio --scope user singstalt -- node <이 폴더>/bin/singstalt-mcp.mjs
```

Codex (`config.toml`):

```toml
[mcp_servers.singstalt]
command = "node"
args = ["<이 폴더>/bin/singstalt-mcp.mjs"]
startup_timeout_sec = 25
```

그 밖의 클라이언트는 같은 명령을 stdio 서버로 등록하거나, 떠 있는 서버의 `http://127.0.0.1:4610/mcp`(Streamable HTTP)에 붙습니다.

연결한 뒤에는 에이전트에게 "싱스탈트로 ○○ 화면을 디자인해 줘"라고 하면 됩니다. 에이전트는 `get_guide`로 작업 순서를 읽고 시작합니다.

## 시안을 뽑는 두 가지 방식

| | 문장 프롬프트 | 레이어 프롬프트 (Ming) |
|---|---|---|
| 맞는 모델 | GPT Image 등 | Ming Image 0.2 Design (공개 가중치, 로컬 ComfyUI) |
| 배치 | 내용만 주고 배치는 이미지 모델에 맡긴다 | 에이전트가 구획을 나눠 레이어마다 위치를 준다 |
| 한글 | 대체로 정확하다 | 철자가 틀린다. 자리와 조판만 가져오고 글자는 에이전트가 넣는다 |
| 캔버스로 옮길 때 | 시안을 보고 구획을 다시 잡는다 | 시안을 뽑을 때 넘긴 구획 상자를 그대로 쓴다 |
| 도구 | `compose_sample_prompt` | `compose_sample_prompt({ template: "ming", layers })` |

Ming 방식에서는 에이전트가 프레임마다 구획 상자와 설명을 넘기면 도구가 좌표 변환과 형식 검사를 맡습니다. 아래는 그렇게 만든 화면입니다. 화면마다 왼쪽이 Ming 시안, 오른쪽이 캔버스에 지은 결과입니다.

![Ming 시안과 캔버스 결과](docs/ming-sample-to-canvas.png)

ComfyUI에 Ming 가중치가 있으면 실행기로 한 장씩 뽑을 수 있습니다. 대기열 끝에 한 번만 제출하고, 끊기면 같은 명령으로 이어서 기다립니다.

```
npm run ming -- --prompt prompt.json --out sample.png --width 864 --height 1872
```

에이전트가 따르는 요령은 `get_guide({ topic: "ming" })`에 있습니다.

## 화면

| 주소 | 화면 |
|---|---|
| `/` | 문서 목록. 카드, 격자, 줄 세 가지로 볼 수 있고 이름으로 찾거나 정렬할 수 있습니다. 라이브 중인 문서에 LIVE 표시가 붙습니다. 지운 문서는 휴지통(`/trash`)으로 가고 거기서 되살리거나 완전히 지웁니다. |
| `/d/<id>` | 작업 화면. 시안과 캔버스를 나란히 보거나 경계선을 움직여 겹쳐 보고, 캔버스만 볼 수도 있습니다. 프레임이 여럿이면 전체나 한 프레임을 고릅니다(`,` 이전, `.` 다음). 라이브와 다시 보기 모두 에이전트가 그리는 프레임으로 화면이 따라가고, 직접 고르거나 화면을 움직이면 멈췄다가 "따라가기"로 돌아옵니다. 구조와 속성을 열고, 과정 기록의 눈금을 눌러 조작을 되짚을 수 있습니다. |
| `/d/<id>/live` | 크게 보기. 에이전트가 그리는 동안 LIVE로 따라갑니다. 작업이 끝나면 다시 보기와 배속이 열립니다. |
| `/d/<id>/play` | 눌러 보기. 역할과 이동을 붙인 화면을 직접 누르고 입력해 봅니다. |

에이전트는 `set_status({ state: "done" })`으로 작업이 끝났음을 알립니다. 알리지 않고 멈추면 10분 뒤에 서버가 끝난 것으로 바꿉니다.

문서를 지우는 일은 사람만 합니다. 에이전트의 도구에는 지우기가 없고, 라이브 중인 문서는 휴지통으로 옮길 수 없습니다.

## 도구

MCP 도구는 35개입니다.

| 묶음 | 도구 |
|---|---|
| 시작과 상태 | `get_guide`, `create_document`, `create_frame`, `list_documents`, `set_request`, `set_status` |
| 시안 | `compose_sample_prompt`, `list_prompt_templates`, `detect_sample_frames`, `set_sample` |
| 그리기 | `apply_ops`, `wrap_in_stack`, `define_component`, `detach_instance`, `undo` |
| 정렬과 검사 | `align`, `distribute`, `match_size`, `check_layout` |
| 보기 | `get_tree`, `screenshot` |
| 글꼴, 아이콘, 키트 | `list_kits`, `get_kit`, `search_fonts`, `preview_fonts`, `search_icons`, `preview_icons` |
| 시안 재기 | `sample_colors`, `sample_bounds`, `sample_shapes`, `sample_table`, `fit_text`, `compare` |
| 내보내기 | `export_html`, `export_pptx` |

캔버스에 올릴 수 있는 것은 프레임(자유 배치와 오토 레이아웃), 글자, 사각형, 타원, 선, 이미지, 아이콘, SVG, 부품(버튼, 입력칸, 표, 목록, 탭 등), 컴포넌트입니다. 조작 형식과 속성은 `get_guide({ topic: "nodes" })`가 알려 줍니다.

함께 들어 있는 것:

- 글꼴 68종 (한글 22종, 라틴 46종)
- 아이콘 세트 7종, 28,165개
- 디자인 키트 5종: `neutral`, `editorial`, `bold`, `soft`, `technical`
- 시안 프롬프트 틀 3종

## 내보내기

- **HTML** (`export_html`): 프레임마다 파일 하나. 역할을 붙인 것은 진짜 버튼, 입력칸, 링크로 나갑니다. 쓰인 글꼴 파일과 그림, 라이선스 목록이 함께 들어갑니다.
- **PowerPoint** (`export_pptx`): 프레임 하나가 슬라이드 한 장이고, 글자는 고칠 수 있는 글상자입니다. 캔버스를 거치지 않은 HTML 파일도 `export_pptx({ html, width, height })`로 바꿀 수 있습니다.

## 라이브 화면 녹화

```
npm run record -- --source data/<문서 id> --out samples/<이름>
```

문서를 새 문서로 처음부터 다시 그리면서 캔버스만 보기를 녹화합니다. `live.mp4`, `preview.gif`, 다시 그린 문서, 내보낸 결과가 `--out` 폴더에 남습니다. ffmpeg가 필요합니다. `--map`으로 바꿈표를 주면 문구와 이미지를 바꿔서 그립니다(형식은 `scripts/record-live.mjs` 머리말).

## 알아 둘 것

만들면서 해 본 실험과 지금의 한계입니다.

- **시안을 픽셀 단위로 똑같이 옮기는 일은 캔버스보다 HTML을 직접 쓰는 쪽이 빠르고 정확했습니다.** 모델 세 가지와 시안 세 가지로 한 번씩 해 본 결과입니다. 그래서 싱스탈트는 시안을 참고해 짓고 정렬을 검사로 보증하는 쪽으로 맞췄습니다. 똑같이 옮기는 것이 목적이면 HTML을 직접 쓰는 편이 낫습니다.
- 캔버스로 지으면 HTML을 직접 쓸 때보다 도구 호출이 3~5배 많습니다. 대신 과정이 보이고, 결과가 객체로 남고, PowerPoint로 나갑니다.
- PowerPoint는 그 PC에 설치된 글꼴만 씁니다. 굵기는 보통과 굵게(600 이상) 두 가지로 나갑니다.
- 내보낸 HTML은 프레임 크기에 맞춘 화면입니다. 반응형과 저장·계산 같은 실제 동작은 받은 프로젝트에서 만듭니다.
- 문서는 조작 기록(`ops.jsonl`)으로 저장됩니다. 장면은 그 기록을 처음부터 접은 결과입니다.

## 폴더

| 폴더 | 내용 |
|---|---|
| `server/` | HTTP, WebSocket, MCP 서버. 에이전트 지침은 `server/guide/`, 시안 프롬프트 틀은 `server/prompt-templates/` |
| `core/` | 장면 모델과 조작 처리. 서버와 브라우저가 함께 씁니다 |
| `viewer/` | 문서 목록, 작업 화면, 캔버스만 보기, 눌러 보기 |
| `kits/`, `library/` | 디자인 키트, 글꼴과 아이콘 목록 |
| `bin/` | MCP 실행기와 명령줄 도우미(`singstalt-call.mjs`) |
| `scripts/` | 라이브 녹화, 샘플 설치, Ming 실행기, 검사 |
| `docs/` | 이 문서에 쓰는 그림 |
| `samples/` | 샘플 문서와 영상 |
| `test/` | 테스트와 테스트 자료 |

## 테스트

```
npm test            # 단위
npm run check       # 타입 검사
npm run test:e2e    # 서버와 뷰어 전체 (Chrome 필요)
npm run test:pptx   # PowerPoint로 열어 확인 (Windows와 PowerPoint 필요)
```

## 라이선스

[The Unlicense](LICENSE)입니다. 조건 없이 자유롭게 쓰고, 고치고, 다시 배포하고, 상업적으로 써도 됩니다. 출처를 밝힐 필요도 없습니다. 샘플 문서와 사진, 영상도 같습니다.

설치할 때 받는 글꼴과 아이콘은 이 저장소의 것이 아닙니다. 글꼴은 Fontsource 패키지와 Pretendard, Wanted Sans 패키지에서, 아이콘은 Iconify 패키지에서 오고, 각각의 라이선스는 해당 패키지를 따릅니다. 내보낸 폴더에는 쓰인 글꼴의 라이선스 목록(`LICENSES.txt`)이 함께 들어갑니다.
