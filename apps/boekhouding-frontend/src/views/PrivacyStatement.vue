<script setup lang="ts">
import '@nldd/design-system/container'
import '@nldd/design-system/simple-section'
import '@nldd/design-system/rich-text'
import '@nldd/design-system/title'
import { getConfig } from '../config'
import { useBackLink } from '../composables/useBackLink'
import { previousPage } from '../router'

const { liveTyping } = getConfig()

// Name where the reader goes back to, rather than a bare "Terug".
useBackLink().set(previousPage.value ?? { text: 'Startpagina', to: '/' })
</script>

<template>
  <nldd-simple-section width="45rem" padding-top="24">
    <nldd-container gap="16">
    <nldd-title size="display-3"><h1>Privacyverklaring</h1></nldd-title>

    <nldd-rich-text>
    <p>
      Invulhulpen is een applicatie van het Ministerie van Binnenlandse Zaken en
      Koninkrijksrelaties (BZK), bedoeld als hulpmiddel bij het uitvoeren van een pre-scan, DPIA of IAMA. In deze
      privacyverklaring leggen we uit welke persoonsgegevens we verwerken, waarom we dat doen,
      en welke rechten je hebt.
    </p>

    <h2>Welke gegevens verwerken we?</h2>
    <p>Bij het gebruik van Invulhulpen verwerken we de volgende persoonsgegevens:</p>
    <ul>
      <li><strong>E-mailadres</strong>: verkregen via de inlogvoorziening (SSO Rijk / RIG Keycloak) bij authenticatie</li>
      <li><strong>Weergavenaam</strong>: verkregen via de inlogvoorziening bij authenticatie</li>
      <li><strong>Bewerkingsgeschiedenis</strong>: welke gebruiker welke velden heeft gewijzigd en wanneer</li>
      <li><strong>Projectlidmaatschap</strong>: welke gebruikers lid zijn van welke projecten en hun rol daarin</li>
      <li><strong>Aanwezigheid in een assessment</strong>: alleen als live samenwerken aan staat, waarbij je ziet wie er nog meer in een assessment werkt. Dan verwerken we je weergavenaam, je interne gebruikers-id en waar je in het assessment bent (het soort assessment, de stap en, als je antwoorden kunt wijzigen, het veld), zolang je dat assessment open hebt</li>
      <li><strong>IP-adres en request-metadata</strong>: worden vastgelegd in serverlogboeken ten behoeve van beveiliging en foutopsporing</li>
    </ul>

    <h2>Waarom verwerken we deze gegevens?</h2>
    <p>We verwerken deze gegevens voor de volgende doeleinden:</p>
    <ul>
      <li><strong>Authenticatie en autorisatie</strong>: om te bepalen wie toegang heeft tot welke projecten</li>
      <li><strong>Samenwerking</strong>: zodat meerdere gebruikers samen aan een assessment kunnen werken</li>
      <li><strong>Audit trail</strong>: om een traceerbare historie te bieden van wie wat heeft gewijzigd, ten behoeve van kwaliteitsborging en verantwoording</li>
    </ul>

    <h2>Rechtsgrond</h2>
    <p>
      De verwerking is gebaseerd op gerechtvaardigd belang
      (<a href="https://eur-lex.europa.eu/legal-content/NL/TXT/?uri=CELEX%3A32016R0679#d1e1883-1-1" target="_blank" rel="noopener noreferrer">artikel 6, lid 1, sub f AVG</a>).
      Het belang is het mogelijk maken om veilig en reproduceerbaar samen te werken aan assessments
      in de context van de overheid.
    </p>

    <h2>Bewaartermijnen</h2>
    <p>
      Persoonsgegevens worden bewaard zolang een project actief is. Wanneer een project wordt
      verwijderd, worden alle bijbehorende gegevens (inclusief bewerkingsgeschiedenis) permanent
      verwijderd. Accountgegevens (e-mailadres, weergavenaam) blijven beschikbaar zolang de
      gebruiker een account heeft.
    </p>
    <p>
      Staat live samenwerken aan, dan zien de leden van het project die hetzelfde assessment op
      dat moment open hebben je naam en waar je in het assessment bent, zolang jij het open hebt.
      Deze aanwezigheid wordt niet opgeslagen en niet gelogd.
      <template v-if="liveTyping">Wat je typt, kunnen zij dan ook meteen zien. De leden van het
      project kunnen nagaan wie welk deel van een tekst typte.</template>
    </p>
    <p>
      Wat je invult en nog niet is opgeslagen, bewaart je browser in het tabblad waarin je werkt.
      Het verdwijnt als je dat tabblad sluit of uitlogt.
    </p>
    <p>
      De applicatie biedt op dit moment geen zelfbedieningsfunctie voor het verwijderen van accounts.
      Wanneer je geen gebruik meer maakt van de applicatie (bijvoorbeeld bij uitdiensttreding),
      kun je contact opnemen om verwijdering van je accountgegevens te verzoeken.
    </p>

    <h2>Ontvangers</h2>
    <p>
      Persoonsgegevens worden niet gedeeld met derden en niet doorgegeven aan landen buiten de
      Europese Economische Ruimte (EER). De gegevens zijn uitsluitend toegankelijk voor gebruikers
      die lid zijn van hetzelfde project, en voor systeembeheerders.
    </p>

    <h2>Beveiliging</h2>
    <p>
      We nemen passende technische en organisatorische maatregelen om je gegevens te beschermen,
      waaronder:
    </p>
    <ul>
      <li>Versleutelde verbindingen (TLS)</li>
      <li>Authenticatie via SSO Rijk (OpenID Connect)</li>
      <li>Rolgebaseerde toegangscontrole (eigenaar, bewerker, commentator, lezer)</li>
      <li>Veld-niveau auditlogging</li>
    </ul>

    <h2>Je rechten</h2>
    <p>Op grond van de AVG heb je de volgende rechten:</p>
    <ul>
      <li><strong>Inzage</strong>: je kunt opvragen welke gegevens we van je verwerken</li>
      <li><strong>Rectificatie</strong>: je kunt onjuiste gegevens laten corrigeren</li>
      <li><strong>Verwijdering</strong>: je kunt verzoeken om verwijdering van je gegevens</li>
      <li><strong>Beperking</strong>: je kunt vragen om beperking van de verwerking</li>
      <li><strong>Bezwaar</strong>: je kunt bezwaar maken tegen de verwerking</li>
    </ul>
    <p>
      Voor het uitoefenen van deze rechten kun je contact opnemen via
      <a href="mailto:digigilde@rijksoverheid.nl">digigilde@rijksoverheid.nl</a>.
    </p>

    <h2>Verplicht of vrijwillig</h2>
    <p>
      Het verstrekken van je e-mailadres en weergavenaam is noodzakelijk om de applicatie te
      kunnen gebruiken. Deze gegevens worden automatisch verstrekt door de inlogvoorziening.
      Zonder deze gegevens kun je niet inloggen en deelnemen aan projecten.
    </p>

    <h2>Geautomatiseerde besluitvorming</h2>
    <p>
      De applicatie maakt geen gebruik van geautomatiseerde besluitvorming of profilering.
    </p>

    <h2>Klacht indienen</h2>
    <p>
      Als je een klacht hebt over de verwerking van je persoonsgegevens, kun je deze indienen
      bij de <a href="https://www.autoriteitpersoonsgegevens.nl/een-tip-of-klacht-indienen-bij-de-ap" target="_blank" rel="noopener noreferrer">Autoriteit Persoonsgegevens</a>.
    </p>

    <h2>Contact</h2>
    <p>
      Ministerie van Binnenlandse Zaken en Koninkrijksrelaties<br />
      E-mail: <a href="mailto:digigilde@rijksoverheid.nl">digigilde@rijksoverheid.nl</a>
    </p>
    </nldd-rich-text>
    </nldd-container>
  </nldd-simple-section>
</template>
