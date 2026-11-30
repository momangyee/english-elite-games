# English Elite Class games

Classroom speaking and English quiz activities.

## English Speaking Stars

Open [`docs/speakers-cup/index.html`](docs/speakers-cup/index.html) in Chrome or Edge, or use the GitHub Pages site after publishing this repository. It works as a standalone HTML file.

Select **設定** to edit speakers, topics, and preparation/speech timings. Save your settings and select **投影模式** for a classroom display. The turn sequence is **A prepares → A speaks → B prepares → B speaks**. Each speaker gets a separate preparation countdown, and only the current speaker’s question and hints are displayed. B’s topic stays hidden throughout A’s preparation and speech.

Press **Start timer** to begin the current step. When the bell rings, choose the next step and start its timer when ready. Use the four step buttons or keyboard shortcuts **1–4** to select a turn. **Next match** starts a fresh match at A’s preparation and hides B’s question again.

Settings are saved in the current browser. Use the export/import buttons to move them between computers. The app also provides an offline HTML download.

## Buzz Arena

[Open the existing hosted Buzz game](https://english-elite-buzz-arena-mo.momangyee.chatgpt.site).

The hosted game currently requires access through its owner's ChatGPT account. Making this GitHub repository public does not change access to that separate hosted site.

The complete application source is in [`buzz-arena/`](buzz-arena/). Teachers host a room and share its link or six-digit code. Groups join on tablets; the teacher opens buzzers, marks answers, and awards points.

Buzz uses a server and a database to coordinate devices. GitHub Pages serves static files and cannot run this multiplayer backend. A separate Worker/server and D1 database are required to deploy Buzz independently; see its README.

## Publish the static website on GitHub Pages

The published [classroom home page](https://momangyee.github.io/english-elite-games/) links to [English Speaking Stars](https://momangyee.github.io/english-elite-games/speakers-cup/) and the separately hosted Buzz game. To publish a fork, open **Settings → Pages**, choose **Deploy from a branch**, select the **main** branch and **/docs**, and save.

This export contains app source, sample questions, and tests. Local game databases, environment files, credentials, generated builds, and the original Sites project identifiers are excluded.

## Check the games

With Node.js installed, run from the repository root:

```sh
node --test tests/speakers-cup.test.cjs buzz-arena/tests/buzz-api.test.mjs
```
