# Ist das wirklich die veröffentlichte App?

[English](verify.md)

Jedes Kapitel läuft im Browser, und der Browser holt es von einer Webadresse wie
https://qr01.le-space.de. Dass dort die App liegt, deren Code hier öffentlich steht, müssen Sie uns
nicht glauben. Sie können es selbst prüfen, ohne Konto und ohne uns zu fragen.

Möglich macht das die **CID**: ein Fingerabdruck, berechnet aus allen Dateien eines Kapitels. Ändert
sich ein Zeichen in einer Datei, ist der Fingerabdruck ein anderer. GitHub schreibt die CID jeder
Version auf, die es veröffentlicht, und die Domain sagt, welche CID sie ausliefert.

Kommen Sie über die eingetippte Adresse des Repositorys oder eine Suchmaschine hierher, nicht nur über
den Link in der App: Eine gefälschte App könnte auf eine gefälschte Seite verlinken.

## In einer Minute, ohne etwas zu installieren

1. Öffnen Sie, [was GitHub veröffentlicht hat](https://github.com/Le-Space/simple-todo/tree/published).
   Unter **Now** steht die CID jedes Kapitels, ein langes Wort, das mit `bafy` beginnt. Fehlt ein
   Kapitel, wurde es zuletzt veröffentlicht, bevor die Liste Ende Dezember 2026 begann.
2. Öffnen Sie in der Tabelle unten, worauf die Domain des Kapitels zeigt. Hinter `dnslink=/ipfs/`
   steht ebenfalls eine CID.
3. Sind beide gleich? Dann zeigt die Domain auf die Version, die GitHub veröffentlicht hat.

Kurz nach einer neuen Version können sich die beiden einige Minuten lang unterscheiden.

| Kapitel        | Adresse                                                      | Worauf die Domain zeigt                                                              |
| -------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------ |
| `main`         | [simple-todo.le-space.de](https://simple-todo.le-space.de)   | [abfragen](https://dns.google/query?name=_dnslink.simple-todo.le-space.de&type=TXT)  |
| `collab01`     | [collab01.le-space.de](https://collab01.le-space.de)         | [abfragen](https://dns.google/query?name=_dnslink.collab01.le-space.de&type=TXT)     |
| `qr01`         | [qr01.le-space.de](https://qr01.le-space.de)                 | [abfragen](https://dns.google/query?name=_dnslink.qr01.le-space.de&type=TXT)         |
| `passkey01`    | [passkey01.le-space.de](https://passkey01.le-space.de)       | [abfragen](https://dns.google/query?name=_dnslink.passkey01.le-space.de&type=TXT)    |
| `acl01`        | [acl01.le-space.de](https://acl01.le-space.de)               | [abfragen](https://dns.google/query?name=_dnslink.acl01.le-space.de&type=TXT)        |
| `privacy01`    | [privacy01.le-space.de](https://privacy01.le-space.de)       | [abfragen](https://dns.google/query?name=_dnslink.privacy01.le-space.de&type=TXT)    |
| `delegation01` | [delegation01.le-space.de](https://delegation01.le-space.de) | [abfragen](https://dns.google/query?name=_dnslink.delegation01.le-space.de&type=TXT) |
| `escrow01`     | [escrow01.le-space.de](https://escrow01.le-space.de)         | [abfragen](https://dns.google/query?name=_dnslink.escrow01.le-space.de&type=TXT)     |
| `invoice01`    | [invoice01.le-space.de](https://invoice01.le-space.de)       | [abfragen](https://dns.google/query?name=_dnslink.invoice01.le-space.de&type=TXT)    |
| `archived01`   | [archived01.le-space.de](https://archived01.le-space.de)     | [abfragen](https://dns.google/query?name=_dnslink.archived01.le-space.de&type=TXT)   |

## In fünf Minuten: die CID aus dem berechnen, was Sie bekommen

Die erste Prüfung glaubt, was die Domain über sich selbst sagt. Diese lädt die App herunter und
berechnet den Fingerabdruck auf Ihrem Rechner. Sie brauchen ein Terminal und
[`ipfs`](https://docs.ipfs.tech/install/command-line/) (nach der Installation einmal `ipfs init`
ausführen). Hier für `qr01`; für ein anderes Kapitel setzen Sie dessen Adresse ein:

```bash
curl -o site.tar "https://qr01.le-space.de/?format=tar"
mkdir site
tar -xf site.tar --strip-components=1 -C site
ipfs add -r -Q --only-hash --hidden --cid-version=1 --chunker=size-262144 site
```

Die letzte Zeile gibt eine CID aus. Sie muss die sein, die GitHub aufgeschrieben hat. Der Gateway
braucht manchmal ein bis zwei Minuten, und wenn er abbricht, starten Sie ihn noch einmal. Hochgeladen
wird nichts (`--only-hash`).

## Für Entwickler: aus dem Code selbst bauen

Die beiden Prüfungen oben zeigen, dass Sie bekommen, was GitHub veröffentlicht hat. Dass GitHub genau
diesen Code veröffentlicht hat, zeigt die dritte: selbst bauen. Der Build ist reproduzierbar: Derselbe
Code ergibt auf jedem Rechner dieselben Dateien und dieselbe CID.

Eines steht nicht im Code: welche Relays ein Kapitel zuerst anwählt. Der Deploy sucht sie heraus und
legt sie in `relay-bootstrap.json` neben die Seite, damit Ihr Build dieselben nehmen kann. Mit git,
Node 22 oder neuer und pnpm, für `qr01` und den Commit, der in der Liste unter **Built from** steht:

```bash
git clone https://github.com/Le-Space/simple-todo.git && cd simple-todo
git checkout <commit>
pnpm install --frozen-lockfile
curl -o ../relays.json https://qr01.le-space.de/relay-bootstrap.json
cd apps/qr01
export VITE_NODE_ENV=production VITE_APP_BRANCH=qr01
export VITE_RELAY_BOOTSTRAP_ADDR_PROD="$(node -p 'JSON.parse(fs.readFileSync("../../../relays.json")).addresses.join()')"
pnpm run build
cp ../../../relays.json build/relay-bootstrap.json
ipfs add -r -Q --only-hash --hidden --cid-version=1 --chunker=size-262144 build
```

- Sehen Sie sich auch die Relay-Adressen an: Sie kommen von der Seite, die Sie prüfen, nicht aus dem
  Code. Ein Relay reicht weiter, was für andere verschlüsselt oder ohnehin öffentlich ist; was er sehen
  kann, steht im [Bedrohungsmodell](threat-model.md) (englisch).
- `escrow01` lässt sich so nicht nachbauen: Sein Build nimmt auch die Adressen der Dienste, die er
  nutzt, aus den Einstellungen des Repositorys. Die ersten beiden Prüfungen gehen auch dort.
- Bauen Sie einen sauberen Klon: Andere Versionen der Abhängigkeiten ergeben andere Dateien.

## Was das zeigt und was nicht

| Es zeigt                                                                   | Es zeigt nicht                                                                                                                                                                                             |
| -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Was Sie heruntergeladen haben, ist die Version, die GitHub veröffentlichte | Dass Ihr Browser dieselben Dateien bekam: Er fragt selbst an und vergleicht sie mit keiner CID. Ein Server, der eine bestimmte Person täuschen will, kann dem Browser andere Dateien geben als der Prüfung |
| Mit eigenem Build: Diese Version ist dieser Code, ohne Zusätze             | Dass der Code fehlerfrei ist. Er ist öffentlich, andere können ihn lesen; siehe [was ein Kapitel schützt](threat-model.md) (englisch)                                                                      |
| Es gilt für den Moment Ihrer Prüfung                                       | Was die Domain morgen ausliefert                                                                                                                                                                           |

Volle Gewissheit gibt heute keine Webseite, egal von wem: Der Browser müsste jede Datei mit einer
öffentlichen Liste vergleichen, bevor er sie ausführt. Mozilla und Cloudflare arbeiten daran
([WAICT](https://hacks.mozilla.org/2026/05/trustworthy-javascript-for-the-open-web/)); bisher gibt es
einen frühen Prototyp in einer Testversion von Firefox. Bis dahin schützt, dass jeder jederzeit
nachprüfen kann und eine Fälschung so auffallen kann.

**Die CIDs unterscheiden sich, und nicht nur einige Minuten nach einer neuen Version?** Melden Sie sich
dort nicht an, und sagen Sie uns in einem [Issue](https://github.com/Le-Space/simple-todo/issues/new)
Bescheid.
