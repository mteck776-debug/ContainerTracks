# Paper Baler Totals by email

The 8:21am email with the "MRF - Previous Day Paper Baler Totals" PDF goes to the Pi, which reads the numbers
and saves them. The Stocktake tab then shows each week's bales and compares it with last week.

```
Outlook rule (forward)  ->  baler@mrflife.com  ->  Cloudflare Email Routing  ->  this Worker  ->  api.mrflife.com/ingest/baler (Pi)
```

## 1. On the Pi (once)
```
sudo apt install poppler-utils          # reads the PDF
cd ~/ContainerTracks && git pull && sudo systemctl restart mrf-api@crcpi5
cat ~/mrf-data/ingest.key               # the ingest key, you paste it into Cloudflare in step 3 (it can only add baler totals)
```

## 2. Cloudflare Email Routing (once)
Cloudflare dashboard -> your domain (mrflife.com) -> Email -> Email Routing -> Enable (it adds its MX records).
Then Routing rules -> Custom address `baler@mrflife.com` -> Action "Send to a Worker" -> pick `mrf-baler-email` (after step 3).

## 3. Deploy the Worker (once, from any computer with Node)
```
cd email-worker
npm install
npx wrangler login
npx wrangler deploy
npx wrangler secret put INGEST_KEY      # paste the key from step 1 when it asks (the typing is hidden)
```

## 4. Outlook
Rule: when a message arrives from the report sender with "Baler Totals" in the subject -> forward to `baler@mrflife.com`.
If Outlook says it can't forward outside the organisation, ask IT to allow that rule or add the address as a recipient of the report.

## Check it
Send the PDF to baler@mrflife.com by hand. Wrangler's `npx wrangler tail` shows "Baler.pdf -> 200 ...".
You can also drop the PDF in on the Stocktake tab (Bales made -> Add a day's PDF).
