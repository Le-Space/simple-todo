# Post-Quanten: wo die Kapitel stehen

Noch bricht kein Quantencomputer die heutige Public-Key-Kryptografie. Schon heute zählt aber, was
jemand **jetzt aufzeichnen und später öffnen** kann. Diese Seite sagt, wo jedes Kapitel steht, was
wir geändert haben, was noch offen ist und worauf wir warten ([English](post-quantum.md)).

Nichts hier ist „quantensicher“. Post-Quanten heißt: gebaut auf Problemen, für die kein
Quantenalgorithmus bekannt ist. Stand: 18. Dezember 2026.

## Kurz gesagt

- **Versiegelte Einträge halten.** Jedes Kapitel, das Einträge versiegelt, tut das mit AES-256-GCM,
  unter Schlüsseln aus dem Passkey oder aus Zufallsbytes. Ein Quantencomputer öffnet das nicht.
- **Die Schwachstelle war die Übergabe eines Schlüssels an jemand anderen.** Ein Listenschlüssel für
  eine andere Person oder ein anderes Gerät wurde mit X25519 verpackt. Die verpackte Kopie liegt
  dauerhaft auf den Relays. Wer sie heute aufbewahrt, öffnet sie, sobald es einen solchen Computer
  gibt.
- **`escrow01` übergibt Schlüssel mit X-Wing**, seit
  [#209](https://github.com/Le-Space/simple-todo/pull/209). X-Wing verbindet ML-KEM-768 und X25519.
  Wer eine Kopie brechen will, muss beide brechen.
- **`privacy01` übergibt Schlüssel ebenfalls mit X-Wing**, seit
  [#219](https://github.com/Le-Space/simple-todo/pull/219).
- **Kopien, die vor der Umstellung übergeben wurden, bleiben, wie sie sind.** Sie bleiben in den
  Logs, und eine spätere Kopie per X-Wing holt sie nicht zurück.
- **Die Verbindungen sind noch nicht umgestellt.** Das hängt an libp2p und an der
  WebRTC-Bibliothek des Relays ([unten](#worauf-wir-warten)).
- **Signaturen können warten.** Eine Signatur lässt sich nicht aufzeichnen und später brechen.
  Fälschen kann man sie erst, wenn es den Computer gibt.

## Drei Arten Kryptografie, drei Antworten

| Art                    | Hier                                                                       | Jetzt aufzeichnen, später öffnen?                             |
| ---------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------- |
| Schlüsselvereinbarung  | X25519: Übergabe von Listenschlüsseln, Noise auf libp2p-Verbindungen       | **Ja.** Das ist der Teil, der zuerst umgestellt wird.         |
| Signaturen             | P-256 (Passkey), secp256k1 und Ed25519 (Einträge, Peer-IDs, Chain)         | Nein. Fälschen geht erst, wenn es den Computer gibt.          |
| Symmetrisch und Hashes | AES-256-GCM, HKDF-SHA-256, SHA-256 (Einträge, abgeleitete Schlüssel, CIDs) | Nein. 256-Bit-Schlüssel haben gegen Grover reichlich Abstand. |

## Kapitel für Kapitel

| Kapitel                                      | Was versiegelt ist                                                                                        | Wie ein Schlüssel zu jemand anderem kommt                       | Stand                                                                     |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `main`, `collab01`                           | Nichts. Die Listen sind öffentlich.                                                                       | Es gibt keinen Schlüssel.                                       | Es geht nur um die Verbindung.                                            |
| `qr01`, `passkey01`, `acl01`, `delegation01` | Nichts. Wer die Adresse einer Liste hat, liest sie.                                                       | Es gibt keinen Schlüssel.                                       | Nur Verbindung und Signaturen.                                            |
| `invoice01`                                  | Versiegelte Listen, AES-256-GCM, unter einem Tresor, in dem jeder Passkey ein Fach hat, das nur er öffnet | Nur symmetrisch, keine Schlüsselvereinbarung.                   | Hält.                                                                     |
| `archived01`                                 | Versiegelte Listen und jedes archivierte Inkrement, AES-256-GCM, unter Schlüsseln aus dem Passkey         | Keine Übergabe: Derselbe Passkey leitet denselben Schlüssel ab. | Hält.                                                                     |
| `privacy01`                                  | Private Listen, AES-256-GCM, ein Schlüssel je Epoche                                                      | HPKE mit **X-Wing** (ML-KEM-768 + X25519)                       | **Erledigt** in [#219](https://github.com/Le-Space/simple-todo/pull/219). |
| `escrow01`                                   | Versiegelte Listen, AES-256-GCM, ein Schlüssel je Liste, Todo und Epoche                                  | HPKE mit **X-Wing** (ML-KEM-768 + X25519)                       | **Erledigt** in [#209](https://github.com/Le-Space/simple-todo/pull/209). |

`escrow01` sperrt außerdem Budgets mit Zamas FHE. Diese Chiffrate sind gitterbasiert, und ein
entschlüsselter Betrag kommt unter einem ML-KEM-512-Schlüssel zum Browser. Die Chain-Seite (Konten,
Signaturen, Sepolia) ist so klassisch wie Ethereum.

## Was wir gebaut haben

**Der Baustein** steckt im Passkey-Provider, seit 0.16.0:
[`./vault/handover`](https://github.com/Le-Space/orbitdb-identity-provider-webauthn-did/blob/main/docs/API.md#vault-hand-over-export)
mit `deriveAgreementKey`, `sealFor` und `openSealed`. Das ist HPKE (RFC 9180) mit X-Wing als KEM.
Der persönliche Schlüssel kommt aus der PRF-Ausgabe des Passkeys, derselbe Passkey ergibt also auf
jedem Gerät denselben Schlüssel. Der Plan und seine Entscheidungen:
[Provider #113](https://github.com/Le-Space/orbitdb-identity-provider-webauthn-did/issues/113).

**`escrow01` nutzt ihn** für jede Kopie eines Listenschlüssels
([security.de.md, „Versiegelte Listen“](../apps/escrow01/docs/security.de.md#versiegelte-listen)):

- Keine Kopie wird mehr mit X25519 verpackt. Alte Kopien lassen sich weiter öffnen.
- Öffnet die Eigentümerin eine Liste zum ersten Mal nach der Umstellung, bekommt jeder Schlüssel,
  der noch eine X25519-Kopie hat, eine neue Epoche, für dieselben Leser.
- Ein Leser, der eine X-Wing-Kopie hält, lehnt eine X25519-Kopie derselben oder einer späteren
  Epoche ab. Ein veralteter oder feindlicher Client kann den Schlüssel so nicht auf dem schwächeren
  Weg zurückgeben.

**`privacy01` nutzt ihn genauso**
([README, „How a second person gets in“](../apps/privacy01/README.md#how-a-second-person-gets-in)),
mit zwei Unterschieden:

- Jeder Admin einer Liste gibt Kopien aus. Die neue Epoche startet deshalb der erste Admin, der die
  Liste nach der Umstellung öffnet, nicht nur die Eigentümerin.
- Es übergibt auch alte Epochen per X-Wing, an einen Leser, dem eine fehlte. Wer das tut,
  versiegelt dem Leser jeden späteren Schlüssel mit, den er nur per X25519 hat. So kostet die Regel
  gegen X25519-Kopien niemanden einen Schlüssel.

**Die Grenzen, offen gesagt:**

- X-Wing ist ein [IETF-Entwurf](https://datatracker.ietf.org/doc/draft-connolly-cfrg-xwing-kem/),
  kein fertiger Standard. Die Bibliothek (`@hpke/hybridkem-x-wing`) besteht die Testvektoren des
  Entwurfs und hat keine unabhängige Prüfung hinter sich.
- X-Wing läuft in JavaScript. Die private Hälfte liegt im Speicher des Tabs, solange eine Kopie
  geöffnet wird.
- Erweist sich ML-KEM-768 als schwach, hält X25519 weiter gegen heutige Computer. Deshalb ist es
  ein Hybrid.

## Noch offen in diesem Repository

- **Kopien aus der Zeit vor der Umstellung**, in `escrow01` und `privacy01`: Sie bleiben
  mit X25519 verpackt, auf jedem Relay und jedem Peer, der sie hält. Eine neue Epoche schützt, was
  danach geschrieben wird. Für ein Geheimnis, das einen Quantencomputer überdauern muss, ist eine
  Liste, deren Schlüssel vor der Umstellung übergeben wurde, der falsche Ort.

## Worauf wir warten

Nichts davon können wir selbst beheben. Die Stände bei den anderen Projekten sind vom 18. Dezember 2026, das DTLS des Relays vom 9. Dezember.

| Was                                          | Heute                                                                                                                                                   | Wartet auf                                                                                                                                                                                                                                         |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| libp2p-Verbindungen (WebSocket, Circuit)     | Noise mit X25519                                                                                                                                        | Einen hybriden Noise-Handshake: [libp2p/specs#727](https://github.com/libp2p/specs/pull/727), [js-libp2p#3683](https://github.com/libp2p/js-libp2p/issues/3683), [js-libp2p#3761](https://github.com/libp2p/js-libp2p/pull/3761). Alle drei offen. |
| WebRTC zwischen zwei Browsern                | DTLS, das machen die Browser. Chrome (ab 149) und Firefox bieten in DTLS 1.3 eine hybride Gruppe an, Safari nicht                                       | Nichts von uns. Quelle: [webrtcHacks](https://webrtchacks.com/post-quantum-cryptography-webrtc/), 8. Dezember 2026. Von uns nicht gemessen.                                                                                                        |
| WebRTC zwischen Browser und Relay            | DTLS 1.2 mit P-256 auf der Seite des Relays                                                                                                             | [libdatachannel#1693](https://github.com/paullouisageneau/libdatachannel/pull/1693) (offen), danach ein Release von node-datachannel und vom Relay.                                                                                                |
| TLS unter einer `wss`-Verbindung zum Relay   | Nicht geprüft                                                                                                                                           | Darin läuft Noise, also entscheidet die Zeile zu den libp2p-Verbindungen.                                                                                                                                                                          |
| Peer-IDs                                     | Ed25519                                                                                                                                                 | ML-DSA-Identitäten: [libp2p/specs#710](https://github.com/libp2p/specs/pull/710), [js-libp2p#3769](https://github.com/libp2p/js-libp2p/pull/3769). Offen.                                                                                          |
| Die Signatur des Passkeys                    | P-256                                                                                                                                                   | Authenticatoren und Browser, die einen Post-Quanten-Algorithmus anbieten.                                                                                                                                                                          |
| Signaturen der Einträge und die DID          | Ein Software-Schlüssel (`main`, `collab01`) oder einer aus dem Passkey: secp256k1, in `privacy01` Ed25519. Die DID ist der P-256-Schlüssel des Passkeys | Die Zeile darüber, danach eine Änderung im Provider. Nicht begonnen.                                                                                                                                                                               |
| Konten und der Treuhand-Vertrag auf Ethereum | secp256k1 und P-256                                                                                                                                     | Ethereum.                                                                                                                                                                                                                                          |

## Was Sie tun können

- **Öffnen Sie Ihre Listen nach dem Update einmal**: in `escrow01` als Eigentümerin oder
  Eigentümer, in `privacy01` als einer ihrer Admins. Das startet die neue Epoche.
- **Legen Sie kein langlebiges Geheimnis in eine Liste, deren Schlüssel vor der Umstellung
  übergeben wurde**, und nie in eine Liste, die nicht versiegelt ist.
- **Lesen Sie, was jedes Kapitel überhaupt schützt**: [threat-model.md](threat-model.md).
