# Win32-Fast-Dispatch · Bündelkern B51

Basis ist `ab682f2f` auf `kern/b51-buendel`. Die Implementierung liegt mit `3164bf44` auf `perf/win32-fastdispatch` im Worktree `wt-codex-w32fd`. Der Schalter gilt spielübergreifend und steht standardmäßig auf **AUS**. Im Harness vor dem Laden `setWorkerFlag("__win32FastDispatch", true)` setzen. Mit `false` und erneutem Laden werden die neuen Pfade abgemeldet.

## Auswahl aus den Profilen

Aus `~/tools/profil_auswertung/STAND.sqlite3` wurden 404 reguläre Profilfenster mit API-Zählern über elf Spiele verwendet. Die beiden Namensvarianten für Half-Life 2D wurden zusammengeführt. Gezählt wurde je kleingeschriebenem DLL-/API-Namen über alle Paket- und Kernvarianten. Die Summen stimmen mit `jp` in den entsprechenden lokalen Rohprofilen aus `~/tools/profil_rekorder/daten/` überein. `jp` enthält abgeschnittene Zeitlisten mit teils hochgerechneten Aufrufzahlen. APIs auf Gast-, WASM- und schnellen JS-Pfaden sind darin nur lückenhaft sichtbar. Die Zahlen geben die beobachtete Rangfolge der Kandidaten an. Die Profilzeit je Aufruf umfasst API-Arbeit, Messung und mögliche Wartezeit. Die Mikrobenchmarks unten messen den Dispatch-Pfad separat.

Die ersten fünf Win32-Aufrufränge sind abgedeckt. `SwapBuffers` (522.641 Aufrufe) hat Renderarbeit und `SleepEx` (296.121) sowie `WaitForSingleObject` (111.427) können den Thread parken. `CallWindowProcA` (106.235), `DefWindowProcA` (100.341) und `DispatchMessageA` (49.393) können Gastcode aufrufen. Diese Aufrufe brauchen andere Ansätze. `TranslateMessage` und `SelectObject` haben eigene Queue- bzw. GDI-Zustandsarbeit. `InterlockedExchangeAdd` ist die einzige Interlocked-Variante mit einem ausgewiesenen Zähler. `TlsGetValue` deckt den synchronen JS-Rückfall der vorhandenen TLS-Gast- und WASM-Pfade ab.

Der Bündelkern bringt bereits schnelle Pfade für `EnterCriticalSection`, `LeaveCriticalSection`, `QueryPerformanceCounter`, `GetTickCount`, `timeGetTime`, `PeekMessageA/W` und `GetAsyncKeyState` mit. Die niedrigen beobachteten Zähler für Enter (35), Leave (1) und PeekMessageA (60) erfassen nur einen Teil ihrer Nutzung. Die Messung unten verwendet die 15 neu angebundenen APIs.

## Mikrobenchmark

Bun 1.4.4 auf Intel Core i7-7700T. Vorher und nachher sind **AUS und EIN im selben Quellstand**. Beide Arme verwenden den produktiven OUT-Dispatcher und dieselben HLE-Implementierungen, mit RAM-/Register-Fixture und einem Scheduler-Adapter für die Übergänge. Der zweite Lauf enthält sieben abwechselnd angeordnete A/B-Paare mit je 100.000 Aufrufen pro Arm und Runde, nach 50.000 Aufrufen Aufwärmung pro Arm. `TryEnterCriticalSection` ist in der Messschleife von einem anderen Thread belegt. `joyGetPosEx` liest einen verbundenen Controller. Bei Rect- und POINT-Abfragen dient ein untergeordnetes Fenster als Ziel.

| API | Profilaufrufe | Profilzeit ms | AUS µs/Aufruf | EIN µs/Aufruf | Änderung ↓ besser |
| --- | ---: | ---: | ---: | ---: | ---: |
| `user32:GetClientRect` | 1.843.390 | 8.826 | 1,482 | 0,931 | −37,2 % |
| `user32:ClientToScreen` | 733.706 | 3.755 | 2,059 | 1,735 | −15,7 % |
| `kernel32:GetLocalTime` | 634.198 | 8.111 | 0,980 | 0,643 | −34,4 % |
| `user32:GetWindowRect` | 626.623 | 4.131 | 0,798 | 0,656 | −17,8 % |
| `kernel32:GetSystemTime` | 574.740 | 3.166 | 1,118 | 0,605 | −45,9 % |
| `gdi32:GdiFlush` | 432.172 | 1.790 | 0,600 | 0,462 | −23,0 % |
| `kernel32:ResetEvent` | 281.996 | 3.149 | 1,277 | 0,933 | −27,0 % |
| `kernel32:TryEnterCriticalSection` | 207.725 | 2.812 | 1,159 | 0,714 | −38,4 % |
| `winmm:joyGetPosEx` | 185.366 | 1.698 | 1,034 | 0,705 | −31,8 % |
| `user32:ScreenToClient` | 107.222 | 684 | 1,724 | 1,429 | −17,1 % |
| `user32:WindowFromPoint` | 104.910 | 547 | 1,588 | 1,130 | −28,9 % |
| `kernel32:GetThreadLocale` | 18.843 | 74 | 1,071 | 0,633 | −40,9 % |
| `user32:GetWindowThreadProcessId` | 17.585 | 80 | 1,305 | 0,718 | −45,0 % |
| `kernel32:InterlockedExchangeAdd` | 204 | 17 | 2,226 | 1,119 | −49,7 % |
| `kernel32:TlsGetValue` | — | — | 1,061 | 0,643 | −39,4 % |

Im ersten Lauf lagen die Medianzeiten ebenfalls bei allen APIs niedriger, um 14,2 bis 52,6 %. Die absoluten Zeiten schwankten zwischen den Läufen. Die Tabelle misst Aufrufkosten auf diesem Host. Spiel-FPS und Ladezeiten wurden nicht gemessen.

```sh
systemd-run --user --scope -p MemoryMax=3G -p MemorySwapMax=2G nice -n 19 \
  bun tools/tests/win32-fast-dispatch.bench.ts
```

## Gastvertrag und Prüfung

Der schnelle Pfad liest die festen stdcall-Argumente vom Gaststack und liefert EAX direkt. Er überspringt das Kopieren des CPU-Kontexts, das Materialisieren der Flags und die generische Behandlung von Ergebnisobjekten. Die Aufrufe durchlaufen weiterhin `onThunkEnter` und den synchronen `THUNK_STUB`-Übergang mit der RET-Bereinigung der jeweiligen API. Virtuelle Zeit und Hypercall-Zeitseite werden wie beim generischen Aufruf aktualisiert. `ResetEvent` verwendet den Scheduler-Pfad für Gastaufrufe und `TryEnterCriticalSection` dieselbe Besitzer- und Lock-Verwaltung wie mit ausgeschaltetem Schalter.

Bei unpassendem RET, Stack-Überlappung, Abweichung der Aufrufkonvention, Einstieg mitten in den Stub sowie aktiven API-Breakpoints oder Registerprüfungen greift der generische Dispatcher. Das WinAPI-Crash-Ringprotokoll bleibt für erfolgreiche Aufrufe verfügbar. Die Aufrufe erscheinen im Fast-Path-Zensus und in dessen Zeitstichproben. Der Übersichtsbericht kann durch den Wechsel der Messstichprobe andere API-Zeitanteile zeigen. Die Mikro-Fixture erfasst weder das reale Zusammenspiel mehrerer Gastthreads und Callback-Ketten noch deren Leistung unter Spielbetrieb.

Die A/B-Paritätsprüfungen vergleichen EAX, Gast-RAM, LastError, Lock-Ownership, ESP und Anzahl sowie Art der Scheduler-Übergänge. Sie decken zusätzlich veraltete und rekursive Lock-Besitzer, nullinitialisierte Locks, ungültige Rücksprünge, überlappende Ausgaben, korrigierte Stub-IDs und Handler-Fehler ab. Mit dem realen Ereignisobjekt prüft der Benchmark, dass `ResetEvent` die Signalisierung löscht. Zehn fokussierte Testdateien ergaben **250 bestanden, 2 übersprungen, 0 fehlgeschlagen**. Der einmalige TypeScript-Lauf meldete drei Nullable-Namen-Diagnosen an zwei Stellen. Beide Stellen verwenden jetzt den vorhandenen Fallback-Namen `unknown`. Die A/B- und Zieltests liefen nach der Korrektur. Die Vorgabe eines einzigen TypeScript-Laufs wurde eingehalten. Kein Browser war beteiligt. Die Profildaten wurden aus der lokalen Kopie gelesen.

## Codegen und AOT

`public/v86.wasm` ist bytegleich mit der Bündelbasis. SHA-256 ist `a71ee757d218e5119846758df7f58fca58610eb109c6e2361b97bdc6974675b9`. Das WASM meldet im Standardzustand JIT-Fingerprint `1830006486 / 3006966906` (lo/hi). Der Schalter registriert nur JS-Handler. Der JIT-Fingerprint, die Gast-Stubs und die BSAOT1-Ladeprüfungen bleiben bei beiden Schalterstellungen gleich.

Der **Neubau des Workers** ändert den Host-Hash im vollständigen BSAOT1-Schlüssel. Für den Rollout kann das Werkzeug aus dem Vorgängerauftrag eine zum neuen Worker passende Paketkopie vorbereiten. Die bisherige Datei bleibt unter ihrem bisherigen Schlüssel nutzbar. Den vollständigen Zielversionssatz liefert `dbg.aot("version")` im Ziel-Worker für das betreffende Spiel.

```sh
bun tools/aot/rekey-reviewed-host.ts ALTES_PAKET GEPRUEFTER_ALTER_WORKER_SHA256 \
  ZIELVERSION_JSON AUSGABEVERZEICHNIS
```

Das Werkzeug prüft den Quellschlüssel und die Gleichheit von Engine, ABI, JIT-Fingerprint und RAM-Layout. Die Kopie gehört beim späteren Rollout neben das Original im AOT-Verzeichnis desselben Containers. Reine OPFS-Aufnahmen müssen zuvor aus dem bisherigen Worker exportiert werden. Der lokale Test mit einem synthetischen gzip-BSAOT1-Paket bestätigte identische Nutzdaten und die Ablehnung eines falschen Quell-Workers, vorhandener Zielpfade sowie abweichender JIT- bzw. RAM-Identitäten. Ein Produktions-Worker und die tatsächlich auszuliefernden Spielepakete waren an diesem Test nicht beteiligt.

---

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

---

# GM8-Kollisions-HLE mit Rotation

## Grundlage und Implementierung

Der Player-Zweig `perf/gm8-rotation` basiert auf `ab682f2f` (`kern/b51-buendel`). Der dort eingecheckte v86-Gitlink `19f73da8` und das Standard-WASM enthalten den GM8-HLE-Export noch nicht. Die Vorher-Messung verwendet den lokalen Bündelkern `8296795c` (`kern/bundle-b51`) mit der vorhandenen achsenparallelen HLE. Dessen Rust-Quellen liegen nach dem Merge `1c0dd204` auch im isolierten v86-Worktree vor. Die Rotation liegt im v86-Commit `13f3e474`, einschließlich des für diesen Versuch gebauten WASM.

Die drei Runner-Ausschnitte des Test-Fixtures stimmen byteweise mit der lokalen Crime-Life-3-EXE aus dem Profilrekorder überein. Der Profilbericht vom 24.11. weist für die Sitzung `ffb71fb2` 209 ms Bildzeit und 88,9 % Gast-CPU im aggregierten Gameplay aus. Die Zensus-Signatur ergibt fünf gleich positionierte Kandidaten und zwei Treffer an anderen Offsets. Der Ausführungsnachweis dieser Arbeit verwendet den Crime-Life-3-Runner.

Der native Laufzeithelfer folgt der x87-Reihenfolge des Runners. Er negiert den Winkel, multipliziert mit dem im relaxed-JIT verwendeten f64-Wert von π und dividiert durch 180. Sinus und Kosinus stammen aus derselben WASM-Mathematikbibliothek wie die emulierten Delphi-Blätter bei `0x403454` und `0x403444`. Die Maskenkoordinaten entstehen aus der inversen Rotation der Ganzzahldifferenzen, danach folgen Skalendivision, Ursprung und Delphi-Floor. Die Arithmetik verwendet getrennte f64-Operationen. Die Schnittfläche wird wie im Runner inklusive ihrer Grenzen in X/Y-Reihenfolge gescannt. [OpenGMK check_collision](https://github.com/OpenGMK/OpenGMK/blob/master/gm8emulator/src/game.rs#L2351), [OpenGMK Maskenkoordinaten](https://github.com/OpenGMK/OpenGMK/blob/master/gm8emulator/src/asset/sprite.rs#L303)

Die Runtime prüft die bei der Runner-Signatur ausgesparten Adressen und relativen Aufrufziele auf die erwarteten Konstanten, Sin/Cos und Delphi-Floor inklusive Trunc/Frac. `fallback_reason 6` zählt bei Rotation eine Abweichung dieser Prüfung. Numerische Sonderfälle wie Nullskalen, nicht normale Rotationsskalen, subnormale Winkel in Radiant oder nicht darstellbare Floor-Eingaben gehen über Grund 5 zum Gast. Die bestehenden FPU- und Speicherprüfungen gelten weiterhin.

## Schalter und AOT

`__gm8CollisionHle` ist standardmäßig **AUS**. Die Rotation verwendet im Versuchskern den bestehenden Schalter und den bestehenden JIT-Aufruf. Der neue Pfad sitzt vollständig im nativen Helper. Die Messung unten prüft den JIT-Fingerprint bei gleichen Schalterstellungen direkt gegen die Baseline.

Der Standardpfad verwendet weiterhin `public/v86.wasm` mit SHA-256 `a71ee757d218e5119846758df7f58fca58610eb109c6e2361b97bdc6974675b9`. BSAOT1 bindet neben dem JIT-Fingerprint auch die konkreten Engine- und Worker-Bytes. Ein regulärer Neubau kann über die eingebettete `__BUILD_SHA__` den Worker-Hash ändern. Der Versuch setzt deshalb auf den vorhandenen DEV-Laborpfad mit eigenem WASM und frischem JIT. So bleiben vorhandene Pakete in ihren bisherigen Deployments verwendbar.

Für einen lokalen DEV-Start mit `?bs=gm8-rotation` kann `vendor/v86/build/v86.wasm` nach `public/apps/source-pair-lab/engines/71e57c91f428ad1472748a0546b91c65ebc93b9b90d2a1194a385375fdcf8da4.wasm` kopiert werden. Vor dem Start des Gasts die folgenden Worker-Flags im sitzungsspezifischen Local Storage setzen und neu laden. Der Offline-Test lädt dasselbe WASM direkt.

```js
localStorage.setItem("bs_debug_flags:gm8-rotation", JSON.stringify({
  __v86LabWasmPath: "/apps/source-pair-lab/engines/71e57c91f428ad1472748a0546b91c65ebc93b9b90d2a1194a385375fdcf8da4.wasm",
  __gm8CollisionHle: true,
  __aotNoAutoLoad: true,
}));
```

## Differenztest

400 achsenparallele und 418 rotierte Fälle vergleichen den Interpreter und den relaxed Gast-JIT mit dem relaxed JIT samt GM8-HLE. Die übrige Delphi-Leaf-Fusion ist dabei aus. Verglichen werden `EAX`, alle erhaltenen GPRs (`EBX`, `ESI`, `EDI`, `EBP`), `ESP` und der komplette Masken- und Rechteckspeicher. Die Fälle enthalten Winkel 0°, 45°, 90°, 180°, 360° und freie Winkel bis 10¹²°, negative und anisotrope Skalen, leere Schnitte sowie Einpixelproben unmittelbar an Masken- und Rundungsgrenzen. Bei geändertem Sinus-Blatt und geändertem Divisor folgt die HLE in beiden Proben dem Gastpfad, mit identischen Ergebnissen.

Die Gleichheit bezieht sich auf den ABI-Rückgabewert, die angegebenen Register und den Datenspeicher. Der x87-Status und temporäre Gast-Stackslots liegen außerhalb dieses Nachweises. Ein Spieltest mit Bildzeiten war nicht Teil der Offline-Messung. Die anderen Zensus-Treffer sind weitere Runner-Kandidaten für einen späteren Laufzeittest.

## Offline-Mikrobench

Fünf Vorher/Nachher-Paare in wechselnder Reihenfolge, Intel i7-7700T und Bun 1.4.4. Jeder Arm wiederholt denselben Satz aus Runner-Aufrufen 240-mal mit JIT, relaxed FPU, Delphi-Leaf-Fusion und GM8-HLE. Gemessen wurde Prozess-CPU-Zeit vom Gaststart bis HLT, einschließlich der JIT-Aufwärmphase. Kleinere CPU-Zeiten sind besser.

| Festes Arbeitspensum | Vorher Median (Min–Max) | Nachher Median (Min–Max) | Änderung Nachher gegenüber Vorher |
| --- | ---: | ---: | ---: |
| 96.000 achsenparallele Aufrufe | 1.372,2 ms (1.261,4–1.438,4) | 1.253,7 ms (1.188,8–1.434,5) | −8,6 % CPU-Zeit, überlappende Spannen |
| 100.320 rotierte Aufrufe | 3.938,5 ms (3.359,2–5.030,6) | 1.874,5 ms (1.788,4–1.933,1) | **−52,4 % CPU-Zeit, 2,10× Durchsatz** |

Im Rotationssatz hatte Vorher jeweils 92.592 Rückfälle mit Grund 6 und null native Treffer. Nachher waren es null Rückfälle und 92.433–92.592 native Treffer. Die übrigen Aufrufe liefen in der Aufwärmphase außerhalb des kompilierten HLE-Aufrufpfads. Alle gemessenen Arme lieferten die gleichen Kollisionsbits. Der JIT-Fingerprint blieb paarweise gleich, mit HLE `2897225451 / 1995285281` und ohne HLE `2471375636 / 2277848074`. Das Baseline-WASM hat SHA-256 `80954ec49077fdb318939b2a590aeb11885568506f71b3714884c7305f52108d`.

Reproduktion im Player-Worktree mit `bun` im `PATH` und dem Kandidaten-WASM im Submodul.

```bash
baseline="$(mktemp --suffix=.wasm)"
git -C vendor/v86 show 8296795c:build/v86.wasm > "$baseline"
systemd-run --user --scope -p MemoryMax=3G -p MemorySwapMax=2G nice -n 19 \
  env BS_GM8_BENCH=1 BS_GM8_BENCH_BASELINE="$baseline" \
  bun test tools/tests/gm8-collision-hle-exec.test.ts tools/tests/delphi-leaf-fusion-exec.test.ts
rm "$baseline"
```

Der gezielte Lauf einschließlich Mikrobench und Delphi-Leaf-Regression ergab **8 bestandene Tests**. Der WASM-Exportcheck, die sieben Tests für ausgelieferte AOT-Pakete, der AOT-Versionierungstest und der einmalige TypeScript-Check bestanden ebenfalls. Für Builds und Tests galten 3 GiB RAM, 2 GiB Swap und Nice 19.
