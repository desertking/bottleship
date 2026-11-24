# Kernneutrale AOT-Pakete

Basis ist der Live-Player `979e0eab` mit v86 `89d6df35`. Die Implementierung liegt auf `feat/aot-kernneutral` (Player `39178168`, v86 `6284a9d0`).

## Format und Startpfad

Ein ausgeliefertes Paket besteht aus Dateien im selben Spielcontainer.

| Pfad relativ zum Spielverzeichnis | Inhalt |
| --- | --- |
| `aot/<container>/pages.v1.json` | Kernneutrale Schicht, JSON `{"version":1,"pages":[…]}`. Eine Zeile enthält SHA-256 über 4 KiB Gast-RAM, Seitenschlüssel, Gast-Dekodiermodus und Einsprünge als Seitenoffsets. JSON und Seitenschlüssel bleiben bei einem Kernwechsel stabil. |
| `aot/<container>/<key>.bsaot` | Optionale WASM-Schicht im bisherigen BSAOT1-Format, roh oder gzip. Der Schlüssel bindet das Paket weiterhin an die vollständige WASM-Identität einschließlich Worker-/Engine-Hash, JIT-Fingerprint und RAM-Layout. |

`kind: "phys"` adressiert eine Gastseite über `physPage` und verlangt ein aktuelles Identity-Mapping. Hinweise aus der Vorarbeit mit `kind: "pe"` verwenden `imageHash` und `rva`, sofern der PE-Loader einen Inhalts-Hash für das geladene Modul erfasst hat. Beide Varianten verlangen eine passende Seitenprüfsumme. Die unterstützten Dekodiermodi sind `flat32-supervisor` und `flat32-user`. WASM-Dispatchzustände und Tabellenslots entfallen in der portablen Schicht.

Beim Laden beginnen OPFS-/WASM-Suche und Seitenhinweis-Download parallel zur Gastinitialisierung. Liegen passende WASM-Einheiten beim PE-Start vor, publiziert sie die bestehende AOT-Transaktion vor dem ersten Gast-Tick. Bei langsamer Lieferung startet der Gast sofort. Passende Einheiten können dann über den bestehenden Wiederholungspfad mit erneuter Byteprüfung publiziert werden, solange die betreffenden Seiten und Slots verfügbar sind. Gibt es keine passenden Einheiten, löst der Player die Seitenhinweise im Hintergrund auf und kompiliert passende Gastbytes über den aktuellen JIT. Ein vorhandenes BSAOT1-Paket ist auch allein ladbar.

Seed-Slices beginnen frühestens 20 ms nach Freigabe. Pro Slice prüft der Worker bis zu acht Seiten und startet höchstens eine Kompilierung. Der Zielwert liegt bei 2 ms Worker-Arbeit pro Slice, bei längeren Slices wächst die Pause. v86 kompiliert höchstens eine Gastseite und übernimmt bis zu 64 Einsprünge daraus. Bereits kompilierte Seiten werden übersprungen. Der Seed läuft bis zu 15 Sekunden, pausiert bei laufender Kompilierung oder angehaltenem Gast und endet beim Spielwechsel. Eine einzelne native Codegen-Operation läuft synchron und ist innerhalb eines Slices nicht unterbrechbar.

## Konvertierung und Schalter

```bash
bun tools/aot/page-hints.ts /tmp/pages.v1.json   /pfad/zum/alten/<key>.bsaot /pfad/zur/fern/aotmeta/<aufnahme>.json
```

Das Werkzeug akzeptiert einen oder mehrere Eingänge pro Spielvariante. Unterstützt sind BSAOT1 (roh und gzip), die dazugehörigen Index-JSONs, versionierte Seitenhinweise aus dem Prototyp, Recorder-Zeilen und die `fern/aotmeta`-Aggregate (`pages[physPage] = {s,f,e,n,…}`). Es vereinigt Offsets nur bei übereinstimmendem Seitenschlüssel, Dekodiermodus und SHA-256. Bei Aggregaten kommen häufiger beobachtete Seiten zuerst. Dateigrenzen sind 4 MiB und 4096 Seiten.

- `deployment.json` mit `"aotPageSeed": false` deaktiviert die portable Schicht für den Player. Standard ist aktiv, sobald eine Datei vorhanden ist.
- Worker-Flag `__aotNoPageSeed` erlaubt isolierte A/B-Tests. `__aotNoAutoLoad` schaltet automatisches AOT insgesamt aus, `__aotNoShipped` schaltet ausgelieferte AOT-Dateien aus.
- `dbg.aot("bootStats")` zeigt die WASM-Entscheidung und `dbg.aot("seedStatus")` zeigt eingereichte, bereits kompilierte, wartende und verworfene Seiten sowie Worker-Zeit. `submitted` zählt eingereichte Kompilierungen.

## Offline-Messung

GTA 1, `gta1-lim.wgb` aus der lokalen Spieltest-Kopie. In beiden Armen lag das alte Paket `382e2e3c87ec259b.bsaot` im lokalen Spielordner. Sein Engine-SHA-256 beginnt mit `fc4d1c8e`, sein JIT-Fingerprint ist `883024336 / 1239665246`. Der gemessene Kern hat `ca7e8cd4` und `749561804 / 2169076316`. Beide Arme suchten nur den aktuellen Schlüssel `509676abbe5d574c` und bekamen HTTP 404, ohne WASM-Replay und mit 0 ms blockierender AOT-Zeit. Der Konverter erzeugte 87 Hinweise auf rund 32 KiB aus dem alten Paket.

Ein Chromium mit frischen Browser-Kontexten pro Arm, SwiftShader-Vulkan, `--mute-audio`, lokaler HTTP-Server und blockierte externe Browseranfragen. Gemessen ab der `load_bundle`-Nachricht. Die Schwelle für flüssige Ausgabe ist ein zusammenhängendes Fenster von mindestens einer Sekunde mit mindestens 24 präsentierten Bildern pro Sekunde und keiner Pause zwischen Bildern über 100 ms.

| GTA 1, Intro per lokalem Manifest übersprungen | Seed aus | Seed an |
| --- | ---: | ---: |
| Laden abgeschlossen | 30,74 s | 31,71 s |
| Erstes präsentiertes Bild | 35,77 s | 36,14 s |
| Zeit bis 24 fps bei maximal 100 ms Bildabstand | >53,7 s | >54,7 s |
| Präsentierte Bilder im Messfenster | 99 | 211 |
| JIT-Kompilierungen im Messfenster | 13 | 43 |
| Seed-Einreichungen / bereits kompiliert / verworfen | 0 / 0 / 0 | 31 / 2 / 54 |

Das Fenster endet ungefähr 23 Sekunden nach Ladeabschluss. Beide Arme erhielten nach Ladeabschluss dieselbe Eingaberegel (Enter alle drei Sekunden nach der ersten Abfrage). Die Variante mit Seed lieferte mehr Bilder und hatte ein um 0,36 s späteres erstes Bild. Der Fallback ist im Spiel nachgewiesen. Der Effekt auf die Zeit bis zur flüssigen Ausgabe bleibt offen. Größter Seed-Slice war 93,1 ms und die aufsummierte Worker-Wandzeit in den Slices betrug 1,31 s. Die längste einzelne Kompilierung kann daher sichtbar sein.

| GTA 1, unverändertes WGB mit Intro | Seed aus | Seed an |
| --- | ---: | ---: |
| Laden abgeschlossen | 11,45 s | 35,65 s |
| Erstes präsentiertes Bild | 13,69 s | 39,17 s |
| Zeit bis 24 fps bei maximal 100 ms Bildabstand | >47,4 s | >71,7 s |
| Zeit bis 15 fps bei maximal 100 ms Bildabstand | >47,4 s | 56,24 s |
| Präsentierte Bilder im Messfenster | 288 | 429 |
| Seed-Einreichungen / bereits kompiliert / verworfen | 0 / 0 / 0 | 49 / 2 / 36 |

Dieser Lauf beobachtete 36 Sekunden ab Ladeabschluss und verwendete keine Eingabe. Die niedrigere 15-fps-Schwelle wurde mit Seed 20,59 Sekunden nach Ladeabschluss erreicht. Ohne Seed blieb sie im 36-Sekunden-Fenster offen. Das frühere erste Bild ohne Seed und die stark unterschiedliche Ladezeit zeigen die Lastschwankung auf dem Host. Die Zahlen sind ein Richtungssignal für höheren Bilddurchsatz in dieser Stichprobe. Der größte Seed-Slice lag bei 140,0 ms, bei 1,46 s kumulierter Worker-Wandzeit.

SCP 087 (`scpA-store.wgb`) diente als zweiter Kompatibilitätstest, mit 28 Sekunden Beobachtung ab Ladeabschluss und Enter im selben Takt wie im ersten GTA-Lauf. Das fremde Paket `31fa06edbadbe157.bsaot` lieferte 687 Hinweise. Das erste Bild kam nach 49,23 s ohne Seed und 59,79 s mit Seed (20,30 s bzw. 23,29 s nach Ladeabschluss). Die Arme lieferten 11 bzw. 12 Bilder und erreichten weder 15 noch 24 fps bei der gewählten Schwelle. Der Seed reichte sieben Seiten ein. Die übrigen 680 blieben unverwendet. Der größte Slice dauerte 98,2 ms.

Erste Versuche mit GTA 1 und SCP 087 brachen auch ohne Seed bei der Canvas-Ausgabe ab. Chromium meldete fehlende SharedImages für die WebGPU-Swapchain. Die Vergleichsläufe verwenden für das Software-Rendering Vulkan statt nur ANGLE/SwiftShader. [Chromium-Issue 575926500](https://issues.chromium.org/issues/575926500)

Aufruf für einen lokalen Vite-Preview mit WGB und beiden AOT-Dateien im jeweiligen Spielordner.

```bash
systemd-run --user --scope -p MemoryMax=4G -p MemorySwapMax=2G nice -n 19 \
  env PLAYWRIGHT_MODULE=/pfad/zu/playwright CHROMIUM=/pfad/zu/chromium \
  BENCH_DURATION_MS=36000 \
  node tools/aot/bench-page-seed.mjs http://127.0.0.1:4197 \
  /lab/gta1-lim.wgb 382e2e3c87ec259b on off
```

## Rollout durch den Koordinator

1. v86-Commit `6284a9d0` aus dem lokalen Submodul und den Player-Zweig bereitstellen. Der Player enthält das dazugehörige `public/v86.wasm`. Worker und Kern gehören in denselben Build.
2. Für den ersten Pilotordner die alten Pakete und passenden `aotmeta`-Dateien lokal konvertieren. `pages.v1.json` neben den vorhandenen `<key>.bsaot`-Paketen unter dem Container der jeweiligen Spiel- und Sprachvariante ausliefern. Fehlende Dateien sollten HTTP 404 zurückgeben.
3. Seitenzahl, `seedStatus`, Zeit bis erstes Bild und Spitzen der Framezeiten in der Pilotvariante beobachten. Für einen Rückschalter genügt `"aotPageSeed": false` in der Deployment-Konfiguration.
4. Bei Übernahme in `aot_zusammenfuehren` die Konvertierung nach einer validierten Zusammenführung rufen. Bei aus einem anderen Verzeichnis stammenden Daten zuerst die Zuordnung zum konkreten WGB prüfen. Die bestehende WASM-Verteilung kann unabhängig weiterlaufen.

Physische Seite und Hash können nach einer anderen Gast-Speicherbelegung, Relokation, einem Patch oder einer anderen Spielvariante abweichen. Das vermindert die Trefferquote. BSAOT1 und SHA-256 autorisieren keine fremden Dateien. Seitenhinweise beeinflussen die Auswahl der x86-Einsprünge. Deshalb `fern/aotmeta` vor öffentlicher Freigabe lokal auswerten und Varianten pilotieren. Der Pfad bringt außerdem einen zusätzlichen kleinen HTTP-Abruf pro Start mit aktivem Seed.

## Verifikation

- v86-Release-Build und Vite-Produktionsbuild abgeschlossen. Das eingecheckte und ausgelieferte WASM sind bytegleich.
- 21 fokussierte Tests für Format, Mapping-/Hashprüfung, ältere Pakete, späte Publikation und Spielpfade bestanden. TypeScript und JIT-Exportprüfung bestanden.
- Der Sitzungszustands-Validator meldet auf dieser Basis weiterhin die bereits vorhandene Bindung `POLL_BACKOFF_HANDLERS`. Die Seed-Arbeit und der Paketabruf werden beim Spielwechsel beendet und sind als transient markiert.
- Kern- und Player-Builds, fokussierte Tests und Browserläufe liefen mit `systemd-run --user --scope -p MemoryMax=4G -p MemorySwapMax=2G nice -n 19`. Spiele und Player wurden lokal bedient. Die fremden Pakete wurden vorab lesend kopiert. Der Import der aotmeta-Aggregatform wurde mit einer lokalen Testdatei geprüft. Live blieb unverändert.
