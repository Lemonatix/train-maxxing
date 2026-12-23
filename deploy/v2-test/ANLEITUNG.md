# v2.0 privat testen – auf einer Subdomain mit Passwort (IONOS)

Ziel: `https://v2.mika-riesterer.de/` zeigt den Stand von Branch `v2.0`,
nur mit Benutzername und Passwort. Die normale Seite
(`mika-riesterer.de/train-maxxing/public/`) bleibt, wie sie ist.

Eigene Subdomain heißt eigene Herkunft im Browser: eigener Service Worker,
eigener Zwischenspeicher, eigene gemerkte Reisen und Einstellungen. Die
Testversion kommt der normalen Seite nicht in die Quere.

## 1. Ordner auf dem Webspace

Neben `/train-maxxing/` einen Ordner `/train-maxxing-v2/` anlegen und
hineinladen (mit `git switch v2.0` lokal):

```
/train-maxxing-v2/
├── .htaccess        ← aus deploy/v2-test/htaccess-vorlage (Schritt 4)
├── .htpasswd        ← Passwortdatei (Schritt 3), NICHT ins Repository
└── public/          ← der ganze Ordner public/ von v2.0
```

Zusätzlich in `public/api/`, wie auf der normalen Seite:

- `config.local.php` (die Schlüssel) – eine Kopie der vorhandenen;
- `fcm-service-account.json`, falls vorhanden;
- `data/delfi/` und `data/gb_fares/` (groß, nicht im Repository) – wie
  bei der normalen Seite hochladen;
- `cache/` muss beschreibbar sein (liegt mit `.htaccess` und `.gitkeep` schon
  im Repository; der Inhalt baut sich von selbst auf).

`public/downloads/` braucht es nicht.

## 2. Subdomain bei IONOS

Im IONOS-Kundenbereich unter „Domains & SSL“ bei `mika-riesterer.de` eine
Subdomain anlegen, z. B. `v2`. Als Ziel den Webspace mit dem Ordner
**`/train-maxxing-v2/public`** wählen (nicht `/train-maxxing-v2`, sonst läge
die Passwortdatei im Netz).

Wichtig: für die Subdomain **SSL aktivieren**. Ohne HTTPS leitet die Seite
um, und Standort und Service Worker gehen nicht. Bis das Zertifikat aktiv
ist, kann es eine Weile dauern.

## 3. Passwortdatei

Lokal im Terminal (fragt zweimal nach dem Passwort; `testerin` durch einen
eigenen Benutzernamen ersetzen):

```bash
printf 'testerin:%s\n' "$(openssl passwd -apr1)" > /tmp/htpasswd-v2
```

Die Datei `/tmp/htpasswd-v2` als `/train-maxxing-v2/.htpasswd` hochladen.
In ihr steht nur ein Hash, nicht das Passwort selbst.

## 4. Pfad eintragen und Schutz einschalten

1. `deploy/v2-test/pfad.php` nach `/train-maxxing-v2/public/pfad.php` laden
   und `https://v2.mika-riesterer.de/pfad.php` aufrufen. Angezeigt wird etwas
   wie `/homepages/12/d123456789/htdocs/train-maxxing-v2/public`.
2. **`pfad.php` gleich wieder löschen.**
3. In `htaccess-vorlage` die Zeile `AuthUserFile` anpassen: der angezeigte
   Pfad, aber mit `/.htpasswd` statt `/public` am Ende, also z. B.
   `AuthUserFile /homepages/12/d123456789/htdocs/train-maxxing-v2/.htpasswd`
   **Bei IONOS `/kunden` davorsetzen**, also
   `AuthUserFile /kunden/homepages/12/d123456789/htdocs/train-maxxing-v2/.htpasswd`:
   PHP sieht den Pfad ohne, Apache braucht ihn mit. Ohne `/kunden` kommt
   nach der Passworteingabe „Internal Server Error“ – auch bei falschem
   Passwort.
4. Als `/train-maxxing-v2/.htaccess` hochladen.

Ab jetzt fragt der Browser nach Benutzername und Passwort.

## 5. Benutzen

- Am Handy die Adresse im Browser öffnen, einmal anmelden – der Browser
  merkt es sich. Über „Zum Startbildschirm hinzufügen“ wie eine App.
- **Aktualisieren:** nur `public/` neu hochladen (bzw. die geänderten
  Dateien). `.htaccess`, `.htpasswd` und `config.local.php` bleiben.
- **Cronjob:** siehe nächster Abschnitt.

## 6. Cronjob einrichten

**Seit dem 23.12.2026 zeigt `https://train-maxxing.de/` auf denselben Ordner.**
Ruft der Cronjob eine Adresse auf, gehört dort jetzt `https://train-maxxing.de/api/…`
hinein, bevor die Subdomain `v2.` gelöscht wird. Ein Cronjob mit Dateipfad
(`php …/push_worker.php`) bleibt, wie er ist.

Einmal pro Minute. Er verschickt die Mitteilungen bei gesperrtem Bildschirm,
misst die Verspätung von gestern und heute (das DB-Archiv hinkt einen Tag
nach) und lernt die Baureihen. Ohne ihn fehlen genau diese drei Dinge.

Auf der Hauptseite läuft er schon. Am einfachsten dort nachsehen, wo er
eingetragen ist, und ihn kopieren:

- **Aufruf über eine Adresse** (cron-job.org oder ähnlich): denselben Eintrag
  noch einmal anlegen und nur den vorderen Teil ändern. Aus
  `https://mika-riesterer.de/train-maxxing/public/api/…` wird
  `https://v2.mika-riesterer.de/api/…`; `?action=pushtick&key=…` bleibt
  gleich, solange `config.local.php` eine Kopie der Hauptseite ist.
  Ist der Passwortschutz an, dort unter „HTTP-Authentifizierung“ Benutzername
  und Passwort eintragen.
- **Cronjob bei IONOS** (nicht in jedem Paket): denselben Befehl noch einmal,
  mit `/train-maxxing-v2/` statt `/train-maxxing/` im Pfad:
  `php …/train-maxxing-v2/public/api/push_worker.php`, jede Minute.

Prüfen: `https://v2.mika-riesterer.de/api/?action=pushkey` zeigt nach ein bis
zwei Minuten `"running":true`.

## 7. Gelerntes mitnehmen

`fleet-kopieren.php` nach `/train-maxxing-v2/public/api/` laden, einmal
aufrufen, danach löschen. Kopiert Baureihen und gemessene Verspätungen von der
Hauptseite. Mehrfach aufrufen schadet nicht: Vorhandene Messwerte bleiben, es
kommen nur fehlende Tage dazu.

## 8. Wenn v2 später die Hauptseite wird

**Erledigt über die eigene Domain** (23.12.2026): `train-maxxing.de` zeigt auf
`/train-maxxing-v2/public/`, umgezogen werden muss nichts. Der alte Ordner
`/train-maxxing/` und sein Cronjob bleiben, solange jemand die App bis 1.7.3
nutzt: Sie holt ihre Daten dort. Der Rest dieses Abschnitts gilt nur, falls
der Ordner doch einmal getauscht wird.

Die alte Seite vorher als Ganzes umbenennen, nicht löschen. In den neuen
Hauptordner gehören aus der alten: `public/api/config.local.php`,
`public/api/fcm-service-account.json`, `public/api/data/delfi/`,
`public/api/data/gb_fares/`, `public/downloads/` und der ganze Ordner
`public/api/cache/` (Messwerte, Baureihen, angemeldete Mitteilungen,
abgeglichene Reisen, geteilte Verbindungen). Der Cronjob der Hauptseite läuft
dann weiter; der für v2 kann weg.

## Prüfen, dass der Schutz greift

In einem privaten Fenster `https://v2.mika-riesterer.de/` und
`https://v2.mika-riesterer.de/api/?action=health` aufrufen: beide müssen
nach dem Passwort fragen. `…/manifest.webmanifest` darf ohne Passwort
kommen (nur Name, Farben, Symbol).
