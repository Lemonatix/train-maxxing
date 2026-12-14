<?php
/**
 * Vorlage für API-Schlüssel. Kopieren nach config.local.php und ausfüllen:
 *
 *   cp public/api/config.local.example.php public/api/config.local.php
 *
 * config.local.php ist per .gitignore ausgenommen - sie landet nie auf
 * GitHub - und per .htaccess für Browser gesperrt. Auf den Server gehört
 * sie trotzdem, per FTP wie die anderen Dateien.
 *
 * Alles hier wird über config.php gelegt; leere Werte schalten nichts ein.
 */

return [
    'providers' => [
        // opentransportdata.swiss (api-manager.opentransportdata.swiss):
        // Anwendung anlegen, "OJP 2.0" abonnieren, Token hier eintragen.
        'swiss' => [
            'token' => '',
            // "Train Formation Service" - eigener Token: SBB-Wagenreihung
            // im Umstiegsplan und die Baureihe Schweizer Züge.
            'formation_token' => '',
            // "OJP Fare" (Beta) - eigener Token: Schweizer Echtpreise der
            // Preisauskunft NOVA ("Preis der SBB" an der Verbindung).
            'fare_token' => '',
            // "SIRI-SX Planned" - eigener Token: geplante Bauarbeiten und
            // Unterbrüche in der Schweiz für die Baustellen-Karte. Er muss
            // den Datensatz la/siri-sx öffnen (SwissSiriSx.php).
            // "GTFS-RT" (Trip Updates der ganzen Schweiz, SwissGtfsRt.php): eigener
            // Token. Färbt S-Bahnen und Regionalzüge auf der Live-Karte.
            'gtfsrt_token' => '',
            'sirisx_planned_token' => '',
            // "SIRI-SX Unplanned" - eigener Token: kurzfristige Störungen
            // (noch nicht genutzt).
            'sirisx_unplanned_token' => '',
        ],

        // NS API Portal (apiportal.ns.nl): Konto anlegen, Produkt "Ns-App"
        // abonnieren, den Primary Key hier eintragen. Niederländische
        // Echtzeit und Zugpositionen in der Live-Verfolgung.
        'ns' => [
            'api_key' => '',
        ],

        // Rail Data Marketplace (raildata.org.uk): Konto anlegen, Produkt
        // "Live Departure Board" (National Rail) abonnieren, den Consumer Key
        // hier eintragen. Britische Echtzeit in der Live-Verfolgung.
        // Freiwillig, je ein eigener Consumer Key, alle kostenlos:
        //   "Live Arrival and Departure Boards" - auch die Halte vor dem Einstieg,
        //   "Service Details" - der Zug auch nach Ablauf des Zwei-Stunden-Fensters.
        'gb' => [
            'api_key'             => '',
            'arrdep_key'          => '',
            'service_details_key' => '',
        ],

        // DB API Marketplace (developers.deutschebahn.com): Anwendung anlegen,
        // "FaSta", "StaDa" und "Timetables" abonnieren.
        'dbapi' => [
            'client_id' => '',
            'api_key'   => '',
        ],

        // SBB Journey Maps (developer.sbb.ch): alles eintragen, was das
        // Portal nach der Freischaltung nennt - nicht Benötigtes leer lassen.
        'journeymaps' => [
            'api_key'       => '',
            'client_id'     => '',
            'client_secret' => '',
            'token_url'     => '',
            'scope'         => '',
        ],
    ],

    // Benachrichtigungen bei gesperrtem Bildschirm (Web Push). Den ganzen
    // Block erzeugt `php bin/make_push_keys.php` - hier nur die Form.
    'push' => [
        'public'      => '',
        'private_pem' => '',
        'subject'     => 'https://deine-domain.tld/',
        'tick_key'    => '',
        'interval'    => 60,
    ],
];
