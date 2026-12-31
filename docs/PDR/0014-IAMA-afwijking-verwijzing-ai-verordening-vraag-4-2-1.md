# 0014: Afwijking invulhulp IAMA bij de verwijzing naar de AI-verordening in vraag 4.2.1

Datum: 2026-12-07

## Status

Voorgesteld

## Besluit

Vraag 4.2.1 van de invulhulp IAMA verwijst voor de eisen aan hoog-risico AI-systemen naar hoofdstuk III, afdeling 2 van de AI-verordening. Het IAMA v2-document verwijst op die plek naar hoofdstuk 2 van de AI-verordening. De invulhulp wijkt hier bewust af van het IAMA v2-document, omdat de verwijzing in het document zelf onjuist is. De fout zit in het IAMA zelf. De invulhulp had de tekst van het document ongewijzigd overgenomen.

De fout is gemeld bij de beheerder van het IAMA.

## Achtergrond

Vraag 4.2.1 luidt: "Is het algoritme een hoog-risico AI-systeem in de zin van de AI-verordening? Zo ja, toets dan of is voldaan aan de eisen van hoofdstuk 2 van de AI-verordening." De toelichting bij de vraag noemt hetzelfde hoofdstuk. De invulhulp nam deze tekst over uit het IAMA v2-document.

Hoofdstuk II van de AI-verordening (Verordening (EU) 2024/1689) gaat over verboden AI-praktijken (artikel 5). De eisen voor hoog-risico AI-systemen staan in hoofdstuk III, afdeling 2 (artikelen 8 tot en met 15). De verwijzing in het IAMA stuurt de invuller daarmee naar de verkeerde bepalingen. In [issue #635](https://github.com/MinBZK/par-dpia-form/issues/635) is dit gesignaleerd.

De oude verwijzing komt waarschijnlijk uit het voorstel van de Europese Commissie uit 2021. Daarin stonden de eisen voor hoog-risico AI-systemen in titel III, hoofdstuk 2. In de vastgestelde verordening is die indeling gewijzigd.

## Overweging

- De invulhulp volgt het IAMA v2-document zo dicht mogelijk. Afwijkingen blijven beperkt en worden verantwoord (zie ook [PDR 0009](0009-IAMA-afwijkingen-invulhulp-ten-opzichte-van-iama-v2.md)).
- Een verwijzing naar de verboden AI-praktijken bij een vraag over hoog-risico AI-systemen leidt de invuller naar bepalingen die voor deze vraag niet relevant zijn. Dat weegt zwaarder dan gelijkheid met het document.
- Afdeling 2 bevat de eisen waaraan een hoog-risico AI-systeem moet voldoen, en daar gaat de vraag over. Hoofdstuk III als geheel bevat ook de classificatie en de verplichtingen van aanbieders en gebruiksverantwoordelijken.
- Het begrippenkader van de IAMA (`sources/begrippenkader_iama.yaml`) gebruikt al de notatie "hoofdstuk III, afdeling 2".
- De bron van de fout ligt bij het IAMA. Een correctie in de invulhulp lost het probleem alleen op voor gebruikers van de invulhulp. Daarom is de fout ook gemeld bij de beheerder van het IAMA.

## Details

In `sources/iama.yaml` is bij vraag 4.2.1 het volgende aangepast:

- In de vraag en in de toelichting staat "hoofdstuk III, afdeling 2 van de AI-verordening" in plaats van "hoofdstuk 2 van de AI-verordening".
- Die verwijzing linkt in de vraag en in de toelichting naar de afdeling op EUR-Lex: `https://eur-lex.europa.eu/legal-content/NL/TXT/HTML/?uri=CELEX:02024R1689-20260727#cpt_III.sct_2`. Dat is de geconsolideerde tekst van 27 juli 2026, waarin Verordening (EU) 2026/1744 is verwerkt ([issue #798](https://github.com/MinBZK/par-dpia-form/issues/798)). Eerder ging de link naar de tekst uit 2024.
- In de toelichting is "AI- verordening" (met spatie) gecorrigeerd naar "AI-verordening".

De wijziging is doorgevoerd in [PR #636](https://github.com/MinBZK/par-dpia-form/pull/636). De vernieuwde link naar de Beslishulp AI-verordening in dezelfde toelichting valt buiten dit besluit.

## Impact

- **Gebruikers:** de invuller wordt bij vraag 4.2.1 naar de eisen voor hoog-risico AI-systemen verwezen. Wie het IAMA v2-document naast de invulhulp gebruikt, ziet op dit punt een verschil.
- **Ontwikkelteam:** bij een nieuwe versie van het IAMA-document controleren hoe vraag 4.2.1 daarin luidt.
  - Verwijst de nieuwe versie naar hoofdstuk III, afdeling 2, dan neemt de invulhulp de tekst van het document over en vervalt deze afwijking. Dit PDR krijgt dan de status Verouderd.
  - Verwijst de nieuwe versie op een andere manier naar de juiste bepalingen, bijvoorbeeld naar hoofdstuk III als geheel, dan wordt de keuze voor afdeling 2 opnieuw bekeken en dit PDR herzien.
  - Staat de onjuiste verwijzing er nog in, dan blijft de afwijking staan.
- **Beheerder van het IAMA:** de fout is gemeld. De uitkomst daarvan is bij het vastleggen van dit PDR niet bekend.

## Alternatieven

1. **Het IAMA v2-document volgen en hoofdstuk 2 laten staan.** Niet gekozen: de invulhulp zou de invuller dan naar de verboden AI-praktijken verwijzen bij een vraag over hoog-risico AI-systemen.
2. **Verwijzen naar hoofdstuk III als geheel, zoals in issue #635 voorgesteld.** Niet gekozen: de vraag gaat over de eisen aan het systeem, en die staan in afdeling 2. Het begrippenkader van de IAMA gebruikt dezelfde afbakening.
3. **De verwijzing ongewijzigd laten en alleen een opmerking toevoegen dat het document vermoedelijk een fout bevat.** Niet gekozen: de invuller moet dan zelf de juiste bepalingen zoeken, terwijl die vaststaan.
4. **Wachten op een correctie in het IAMA-document.** Niet gekozen: het is niet bekend of en wanneer een nieuwe versie verschijnt. Tot die tijd zou de invulhulp naar de verkeerde bepalingen blijven verwijzen.
