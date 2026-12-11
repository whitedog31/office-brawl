# 오피스 난투 (office-brawl)

브라우저에서 도는 3D 사무실 난투 게임 시안이다. 같은 주소로 들어온 사람끼리 서로 보이고, 때리고, 대화한다.
화면에 나오는 임무 · 이름 · 숫자는 모두 지어낸 것이다.

## 실행

Node 18 이상만 있으면 된다. 따로 설치할 패키지는 없다.

```bash
node server.mjs          # http://localhost:8765
```

| 환경 변수 | 기본값 | 뜻 |
| --- | --- | --- |
| `PORT` | `8765` | 서버 포트 |
| `HOST` | `0.0.0.0` | 받을 주소 |
| `ALLOW_ALL` | (없음) | `1` 이면 어디서 온 접속이든 받는다. 없으면 사설 IP 대역과 이 컴퓨터만 받는다 |

외부 호스팅에 올릴 때는 시작 명령 `node server.mjs`, 환경 변수 `ALLOW_ALL=1` 로 둔다.

## 조작

게임 안에서 `H` 를 누르면 키보드 그림으로 된 조작법 창이 뜬다.

| 키 | 하는 일 |
| --- | --- |
| `W A S D` · `Shift` · `Alt` | 이동 · 질주 · 걷기 |
| `J` · `K` · `L` | 주먹 · 훅(레슬링은 메치기) · 발차기 — 이어 누르면 콤보 |
| `G` · `V` · `Q` | 가드 · 구르기 · 엄폐 |
| `Z` | 가구 들기 · 던지기 |
| `E` · `B` · `T` | 말 걸기 · 상점 · 가까운 사람에게 코인 보내기 |
| `Enter` · `M` | 대화 · 효과음 켜고 끄기 |

## 들어 있는 것

- 캐릭터 만들기: 팀 · 닉네임 · 직급 · 칭호 · 옷 15벌 · 격투 스타일(복싱 · 태권도 · 레슬링)
- NPC · 더미와 싸워 코인을 줍고 상점에서 무기 · 방어구 구입, 로비의 퀘스트 담당에게 임무 받기
- 책상 · 의자 · 파티션 · 소파 들기 · 던지기, 모니터 부수기
- 같이 하기: 위치 · 동작 · 타격 · 대화 · 기록실(킬 · 사망 순위) · 피드백 모으기

## 파일

| 파일 | 내용 |
| --- | --- |
| `index.html` | 게임 전체(Three.js r160 을 CDN 에서 불러온다) |
| `server.mjs` | 파일 보내기 + 같이 하기 서버(Node 기본 모듈만 사용) |
| `quests.json` | 지어낸 임무 목록 |
| `assets/` | 사람 모델 · 동작 · 하늘 · 바닥 그림 |

## 사용한 재료 · 라이선스

| 재료 | 출처 | 라이선스 |
| --- | --- | --- |
| 사람 모델 · 걷기 · 뛰기 동작 | Microsoft Rocketbox Avatar Library | MIT (`assets/avatars/LICENSE-Rocketbox.md`) |
| 주먹 · 점프 · 구르기 등 동작 | Quaternius Universal Animation Library 1 · 2 | CC0 1.0 (`assets/anims/LICENSE-Quaternius-UAL.txt`) |
| 발차기 동작 | KayKit Character Animations 1.1 (Kay Lousberg) | CC0 1.0 (`assets/anims/LICENSE-KayKit.txt`) |
| 하늘 HDRI · 바닥 그림 | Poly Haven | CC0 1.0 |
| Three.js r160 | three.js authors | MIT |

효과음은 파일 없이 브라우저(Web Audio)가 직접 만든다.
