# Post-Quanten: wo die Kapitel stehen

Bis Dezember 2026 ging diese Seite von einem aus: Kein Computer bricht die heutige
Public-Key-Kryptografie, und es zählt nur, was jemand **jetzt aufzeichnet und später öffnet**,
sobald es einen Quantencomputer gibt. Das reicht nicht mehr. US-Behörden sagen seit Dezember 2026,
mathematische Funde von KI-Laboren gefährdeten einen Teil der klassischen Public-Key-Kryptografie,
und sie nennen die Verfahren. Fast jede Signatur und jede Schlüsselvereinbarung in diesem
Repository gehört dazu.

Diese Seite sagt, wo jedes Kapitel steht, was wir geändert haben, was noch offen ist und worauf
wir warten ([English](post-quantum.md)).

Nichts hier ist „quantensicher“. Post-Quanten heißt: gebaut auf Problemen, für die kein
Quantenalgorithmus bekannt ist. Stand: 1. Januar 2027.

## Was sich im Dezember 2026 geändert hat

- **2. Dezember:** ONCD, NSA und CISA
  [erklären](https://www.nsa.gov/Press-Room/Press-Releases-Statements/Press-Release-View/Article/4662453/joint-statement-from-oncd-nsa-and-cisa-on-recent-advances-in-cryptographic-and/),
  KI-Labore hätten Funde gemeldet, die die Sicherheit einiger heute üblicher Kryptografie betreffen.
  Eine unmittelbare und großflächige Gefahr sehen sie darin nicht, drängen aber auf den Umstieg.
- **30. Dezember:** ODNI, ONCD, NSA, CISA und NIST
  [nennen die Verfahren](https://www.nsa.gov/Press-Room/Press-Releases-Statements/Press-Release-View/Article/4687735/usg-follow-up-joint-statement-on-post-quantum-cryptography/),
  die beschleunigt ersetzt werden sollen:
  - sofort: DSA, veraltete Diffie-Hellman-Gruppen und Pairing-basierte Kryptografie;
  - zügig: Kryptografie auf elliptischen Kurven über Primkörpern, außer P-384 und P-521. Als
    Beispiele stehen dort ECDH und ECDSA mit P-256 und Ed25519.
- **NIST** führt Kurven unter 384 Bit seit dem 30. Dezember als abgekündigt und will sie nach dem 31. Dezember 2027 für neue Signaturen und neue Schlüsselvereinbarungen nicht mehr zulassen
  ([Zeitplan](https://csrc.nist.gov/projects/crypto-transitions/timelines)). Alte Signaturen zu
  prüfen bleibt erlaubt. Das bindet US-Behörden, nicht uns. Wir nehmen es als das deutlichste
  öffentliche Signal.
- **Das BSI** sieht am 3. Dezember
  [keine unmittelbare und großflächige Gefährdung](https://www.bsi.bund.de/DE/Service-Navi/Presse/Pressemitteilungen/Presse2026/261203_Umstieg_quantensichere_Kryptografie.html),
  schließt eine Gefährdung in absehbarer Zeit aber nicht aus und rät zum zügigen Umstieg.
- **Was niemand öffentlich sagt:** was gefunden wurde, was ein Angriff kostet und ob es schon einen
  gibt. Von einem Quantencomputer ist in keiner der Erklärungen die Rede.
- **X25519 und secp256k1** nennt die Erklärung nicht beim Namen. Beide sind Kurven über
  Primkörpern mit weniger als 384 Bit. Wir behandeln sie deshalb als gemeint.
- **Was bleibt:** NIST hält an ML-KEM und ML-DSA fest. AES-256, SHA-256 und HKDF sind nicht
  betroffen.

## Kurz gesagt

- **Versiegelte Einträge halten.** Jedes Kapitel, das Einträge versiegelt, tut das mit AES-256-GCM,
  unter Schlüsseln aus dem Passkey oder aus Zufallsbytes. Daran ändern weder ein Quantencomputer
  noch die Erklärungen vom Dezember etwas.
- **`escrow01` und `privacy01` übergeben Schlüssel mit X-Wing**, seit
  [#209](https://github.com/Le-Space/simple-todo/pull/209) und
  [#219](https://github.com/Le-Space/simple-todo/pull/219). X-Wing verbindet ML-KEM-768 und X25519.
  Die X25519-Hälfte zählen wir seit Dezember nicht mehr als Schutz. Eine Kopie hält, solange
  ML-KEM-768 hält.
- **Kopien, die vor der Umstellung übergeben wurden, sind nur mit X25519 verpackt** und liegen
  dauerhaft auf den Relays. Bisher hieß es hier: Wer sie aufbewahrt, öffnet sie, sobald es einen
  Quantencomputer gibt. Heute müssen wir sagen: möglicherweise früher.
- **Die Verbindungen sind nicht umgestellt.** libp2p vereinbart Schlüssel mit X25519, der Relay
  bei WebRTC mit P-256. Beides gehört zu den genannten Kurven. Das hängt an libp2p und an der
  WebRTC-Bibliothek des Relays ([unten](#worauf-wir-warten)).
- **Signaturen können nicht mehr warten.** Bis Dezember stand hier, eine Signatur lasse sich erst
  fälschen, wenn es den Quantencomputer gibt. Jede Signatur in diesem Repository nutzt P-256,
  Ed25519 oder secp256k1, also Kurven der genannten Art. Selbst umstellen können wir davon wenig
  ([unten](#was-eine-gefälschte-signatur-hier-bedeuten-würde)).

## Drei Arten Kryptografie, drei Antworten

| Art                    | Hier                                                                                              | Jetzt aufzeichnen, später öffnen? | Seit Dezember 2026                                                                     |
| ---------------------- | ------------------------------------------------------------------------------------------------- | --------------------------------- | -------------------------------------------------------------------------------------- |
| Schlüsselvereinbarung  | X25519 (Noise auf libp2p-Verbindungen, alte Kopien von Listenschlüsseln), P-256 (DTLS des Relays) | **Ja.**                           | Beide Kurven gehören zu den genannten. Das ist der Teil, der zuerst umgestellt wird.   |
| Signaturen             | P-256 (Passkey), secp256k1 und Ed25519 (Einträge, Peer-IDs, Chain)                                | Nein.                             | Alle drei gehören zu den genannten. Fälschen setzt keinen Quantencomputer mehr voraus. |
| Symmetrisch und Hashes | AES-256-GCM, HKDF-SHA-256, SHA-256 (Einträge, abgeleitete Schlüssel, CIDs)                        | Nein.                             | Nicht betroffen.                                                                       |

## Was eine gefälschte Signatur hier bedeuten würde

Noch ist kein Angriff öffentlich bekannt. Wer aus einem öffentlichen Schlüssel den privaten
errechnen könnte, könnte hier:

- **Einträge im Namen einer anderen Person schreiben.** Eine Signatur sagt, wer einen Eintrag
  geschrieben hat und wer in eine Liste schreiben darf. Das gilt in jedem Kapitel.
- **Sich als ein anderer Peer oder Relay ausgeben.** Die Peer-ID ist ein Ed25519-Schlüssel.
- **Über ein Konto auf Ethereum verfügen**, in `escrow01`.

Eine versiegelte Liste **lesen** könnte er damit nicht. Dazu braucht es den Listenschlüssel.

## Kapitel für Kapitel

| Kapitel                                      | Was versiegelt ist                                                                                        | Wie ein Schlüssel zu jemand anderem kommt                       | Stand                                                                                                               |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `main`, `collab01`                           | Nichts. Die Listen sind öffentlich.                                                                       | Es gibt keinen Schlüssel.                                       | Verbindung und Signaturen sind offen.                                                                               |
| `qr01`, `passkey01`, `acl01`, `delegation01` | Nichts. Wer die Adresse einer Liste hat, liest sie.                                                       | Es gibt keinen Schlüssel.                                       | Verbindung und Signaturen sind offen. Wer schreiben darf, hängt allein an Signaturen.                               |
| `invoice01`                                  | Versiegelte Listen, AES-256-GCM, unter einem Tresor, in dem jeder Passkey ein Fach hat, das nur er öffnet | Nur symmetrisch, keine Schlüsselvereinbarung.                   | Das Versiegelte hält. Signaturen sind offen.                                                                        |
| `archived01`                                 | Versiegelte Listen und jedes archivierte Inkrement, AES-256-GCM, unter Schlüsseln aus dem Passkey         | Keine Übergabe: Derselbe Passkey leitet denselben Schlüssel ab. | Das Versiegelte hält. Signaturen sind offen.                                                                        |
| `privacy01`                                  | Private Listen, AES-256-GCM, ein Schlüssel je Epoche                                                      | HPKE mit **X-Wing** (ML-KEM-768 + X25519)                       | Übergabe **erledigt** in [#219](https://github.com/Le-Space/simple-todo/pull/219). Signaturen sind offen.           |
| `escrow01`                                   | Versiegelte Listen, AES-256-GCM, ein Schlüssel je Liste, Todo und Epoche                                  | HPKE mit **X-Wing** (ML-KEM-768 + X25519)                       | Übergabe **erledigt** in [#209](https://github.com/Le-Space/simple-todo/pull/209). Signaturen und Chain sind offen. |

`escrow01` sperrt außerdem Budgets mit Zamas FHE. Diese Chiffrate sind gitterbasiert, und ein
entschlüsselter Betrag kommt unter einem ML-KEM-512-Schlüssel zum Browser. Die Chain-Seite (Konten,
Signaturen, Sepolia) ist so klassisch wie Ethereum: Konten signieren mit secp256k1, und die
Validatoren mit BLS, einem Pairing-basierten Verfahren.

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
- Ein Hybrid hält, solange eine seiner Hälften hält. Bis Dezember stand hier, X25519 fange es
  auf, falls ML-KEM-768 sich als schwach erweist. Darauf verlassen wir uns nicht mehr: Es kommt
  jetzt auf ML-KEM-768 an.

## Noch offen in diesem Repository

- **Kopien aus der Zeit vor der Umstellung**, in `escrow01` und `privacy01`: Sie bleiben
  mit X25519 verpackt, auf jedem Relay und jedem Peer, der sie hält. Eine neue Epoche schützt, was
  danach geschrieben wird. Was vor der Umstellung in einer solchen Liste stand, kann lesbar
  werden, und seit Dezember wissen wir nicht mehr, wann.
- **Signaturen der Einträge.** Der Schlüssel, der Einträge signiert, ist ein Software-Schlüssel,
  abgeleitet aus dem Passkey (secp256k1, in `privacy01` Ed25519). Ihn auf ML-DSA umzustellen,
  verlangt keine neuen Authenticatoren, aber Änderungen in OrbitDB, im Provider und in jedem Relay.
  Ganz hilft es erst, wenn auch die Bindung dieses Schlüssels an die DID nicht mehr an der
  P-256-Signatur des Passkeys hängt. Nicht begonnen.

## Worauf wir warten

Nichts davon können wir selbst beheben. Die Stände bei den anderen Projekten sind vom

1. Januar 2027, das DTLS des Relays vom 9. Dezember 2026.

| Was                                          | Heute                                                                                                                                                   | Wartet auf                                                                                                                                                                                                                                         |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| libp2p-Verbindungen (WebSocket, Circuit)     | Noise mit X25519                                                                                                                                        | Einen hybriden Noise-Handshake: [libp2p/specs#727](https://github.com/libp2p/specs/pull/727), [js-libp2p#3683](https://github.com/libp2p/js-libp2p/issues/3683), [js-libp2p#3761](https://github.com/libp2p/js-libp2p/pull/3761). Alle drei offen. |
| WebRTC zwischen zwei Browsern                | DTLS, das machen die Browser. Chrome (ab 149) und Firefox bieten in DTLS 1.3 eine hybride Gruppe an, Safari nicht                                       | Nichts von uns. Quelle: [webrtcHacks](https://webrtchacks.com/post-quantum-cryptography-webrtc/), 8. Dezember 2026. Von uns nicht gemessen.                                                                                                        |
| WebRTC zwischen Browser und Relay            | DTLS 1.2 mit P-256 auf der Seite des Relays                                                                                                             | [libdatachannel#1693](https://github.com/paullouisageneau/libdatachannel/pull/1693) (offen; Version 0.25.1 vom 30. Dezember enthält ihn nicht), danach ein Release von node-datachannel und vom Relay.                                             |
| TLS unter einer `wss`-Verbindung zum Relay   | Nicht geprüft                                                                                                                                           | Darin läuft Noise, also entscheidet die Zeile zu den libp2p-Verbindungen.                                                                                                                                                                          |
| Peer-IDs                                     | Ed25519                                                                                                                                                 | ML-DSA-Identitäten: [libp2p/specs#710](https://github.com/libp2p/specs/pull/710), [js-libp2p#3769](https://github.com/libp2p/js-libp2p/pull/3769). Offen.                                                                                          |
| Die Signatur des Passkeys                    | P-256                                                                                                                                                   | Authenticatoren und Browser, die ML-DSA anbieten. Wer das heute tut, haben wir nicht geprüft.                                                                                                                                                      |
| Signaturen der Einträge und die DID          | Ein Software-Schlüssel (`main`, `collab01`) oder einer aus dem Passkey: secp256k1, in `privacy01` Ed25519. Die DID ist der P-256-Schlüssel des Passkeys | Für die DID: die Zeile darüber. Für die Einträge: OrbitDB und eine Änderung im Provider. Nicht begonnen.                                                                                                                                           |
| Konten und der Treuhand-Vertrag auf Ethereum | secp256k1 und P-256; die Validatoren signieren mit BLS                                                                                                  | Ethereum.                                                                                                                                                                                                                                          |

## Was Sie tun können

- **Öffnen Sie Ihre Listen nach dem Update einmal**: in `escrow01` als Eigentümerin oder
  Eigentümer, in `privacy01` als einer ihrer Admins. Das startet die neue Epoche.
- **Legen Sie kein Geheimnis in eine Liste, deren Schlüssel vor der Umstellung übergeben wurde**,
  und nie in eine Liste, die nicht versiegelt ist.
- **Verlassen Sie sich bei Wichtigem nicht allein darauf, wer laut Signatur etwas geschrieben
  hat.** Diese Kapitel sind ein Tutorial, kein geprüftes Produkt.
- **Lesen Sie, was jedes Kapitel überhaupt schützt**: [threat-model.md](threat-model.md).
