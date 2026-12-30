-- Multi-agent operating system: registry, call audit, coaching, training, link audits. Safe to run twice.
ALTER TABLE agents ADD COLUMN IF NOT EXISTS is_certified BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE agents ADD COLUMN IF NOT EXISTS certified_at TIMESTAMPTZ;
ALTER TABLE agents ADD COLUMN IF NOT EXISTS must_ack_coaching BOOLEAN NOT NULL DEFAULT FALSE;

-- nineance_calls is also created by the app (lib/nineanceDb.js), so it may not exist yet on a fresh database.
DO $$ BEGIN
  IF to_regclass('public.nineance_calls') IS NOT NULL THEN
    ALTER TABLE nineance_calls ADD COLUMN IF NOT EXISTS true_connected BOOLEAN;
    ALTER TABLE nineance_calls ADD COLUMN IF NOT EXISTS audio_bytes INTEGER;
    ALTER TABLE nineance_calls ADD COLUMN IF NOT EXISTS audio_valid BOOLEAN;
    ALTER TABLE nineance_calls ADD COLUMN IF NOT EXISTS qa_status TEXT NOT NULL DEFAULT 'pending';
    ALTER TABLE nineance_calls DROP CONSTRAINT IF EXISTS nineance_calls_qa_status_chk;
    ALTER TABLE nineance_calls ADD CONSTRAINT nineance_calls_qa_status_chk CHECK (qa_status IN ('pending','skipped_short','skipped_no_audio','queued','transcribed','scored','error'));
    CREATE INDEX IF NOT EXISTS nineance_calls_qa_idx ON nineance_calls (started_at DESC) WHERE qa_status IN ('pending','queued');
    -- Truth fix for history: connected = talk time, not "answered_at".
    UPDATE nineance_calls SET true_connected = (talk_secs > 0), connected = (talk_secs > 0) WHERE true_connected IS NULL;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS product_profiles (
  key TEXT PRIMARY KEY, name TEXT NOT NULL, rubric JSONB NOT NULL, lexicon JSONB NOT NULL, price_tolerance INT NOT NULL DEFAULT 5,
  pass_score INT NOT NULL DEFAULT 80, links JSONB NOT NULL DEFAULT '[]'::jsonb, active BOOLEAN NOT NULL DEFAULT TRUE, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
INSERT INTO product_profiles (key, name, rubric, lexicon) VALUES ('arjuna_tea', 'Arjuna Tea', '[{"key":"greeting","label":"Greeting","weight":10,"say":"Namaste ji, good morning.","any":["namaste","namaskar","hello","good morning","good afternoon","good evening","नमस्ते","नमस्कार","हेलो","हैलो"]},{"key":"brand","label":"Says who is calling","weight":10,"say":"Main Jaadu Diet se baat kar raha hoon.","any":["jaadu diet","jadu diet","jadoo diet","जादू डाइट","जादु डाइट","arjuna","अर्जुन"]},{"key":"recording_notice","label":"Recording notice","weight":5,"say":"Yeh call quality ke liye record ho rahi hai.","any":["record","रिकॉर्ड","रिकार्ड"]},{"key":"identity","label":"Checks the customer name","weight":10,"say":"Kya meri baat aapse ho rahi hai?","any":["ji bol rahe","bol rahe hain","aapka naam","kya meri baat","ke naam se","बोल रहे","आपका नाम","मेरी बात","के नाम से"]},{"key":"order","label":"Confirms the order and product","weight":10,"say":"Aapne Arjuna Tea ka order kiya tha.","any":["order","ऑर्डर","आर्डर"]},{"key":"amount","label":"Tells the amount and COD","weight":10,"say":"Delivery par itne rupaye dene honge.","any":["rupay","rupees","rupiya","rs ","₹","cod","cash on delivery","रुपय","रुपए","पैसे","कैश"]},{"key":"address","label":"Checks the address","weight":15,"say":"Apna poora pata aur landmark bata dijiye.","any":["address","pata","landmark","pincode","pin code","gali","makaan","पता","एड्रेस","लैंडमार्क","पिनकोड","गली","मकान"]},{"key":"delivery","label":"Tells the delivery time","weight":5,"say":"Parcel kuch hi dinon mein pahunch jayega.","any":["din mein","dinon mein","delivery","deliver","parcel","दिन","डिलीवरी","पार्सल"]},{"key":"consent","label":"Gets a clear yes","weight":15,"say":"Toh main order confirm kar doon?","any":["haan","haa ","yes","theek hai","thik hai","ji bhej","bhej dijiye","bhej do","confirm","ok","हाँ","हां","ठीक है","भेज दी","भेज दो","कन्फर्म","ओके"]},{"key":"closing","label":"Polite close","weight":10,"say":"Dhanyavaad, aapka din shubh ho.","any":["thank","dhanyavad","dhanyavaad","dhanyawad","dhanyawaad","shukriya","aapka din","धन्यवाद","शुक्रिया","थैंक","आपका दिन"]}]'::jsonb, '{"medical_claim":["cure","guaranteed","theek ho jayega","thik ho jayega","dawai band","dawa band","medicine band","stop medicine","blockage khul","bp theek","sugar theek","heart attack nahi","bimari khatam","ilaaj","treatment","ठीक हो जाएगा","ठीक हो जायेगा","दवाई बंद","दवा बंद","ब्लॉकेज खुल","बीमारी खत्म","इलाज","हार्ट अटैक नहीं"],"rudeness":["shut up","bakwas","pagal","bewakoof","chup raho","phone mat karo","बकवास","पागल","बेवकूफ","चुप रहो","बदतमीज"],"affirmative":["haan","haa","yes","theek","thik","bhej","confirm","ok","हाँ","हां","जी","ठीक","भेज","कन्फर्म","ओके"],"price_cue":["rs","₹","rupees","rupee","rupaye","rupay","rupiya","amount","रुपये","रुपए","रुपया","अमाउंट"]}'::jsonb)
  ON CONFLICT (key) DO NOTHING;

CREATE TABLE IF NOT EXISTS agent_registry (
  key TEXT PRIMARY KEY, parent_key TEXT, name TEXT NOT NULL, department TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('supervisor','sub')),
  mode TEXT NOT NULL DEFAULT 'off' CHECK (mode IN ('off','rules')), implemented BOOLEAN NOT NULL DEFAULT FALSE, env_flag TEXT, description TEXT,
  updated_by TEXT, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
INSERT INTO agent_registry (key, parent_key, name, department, kind, mode, implemented, env_flag, description) VALUES
  ('control', NULL, 'Control / COO', 'Control / COO', 'supervisor', 'off', TRUE, NULL, 'Groups the Control / COO sub-agents.'),
  ('control.daily_brief', 'control', 'daily brief', 'Control / COO', 'sub', 'off', TRUE, NULL, 'Morning list of what needs action today (Today screen).'),
  ('control.report_auditor', 'control', 'report auditor', 'Control / COO', 'sub', 'rules', TRUE, 'AGENT_REPORT_AUDIT_ENABLED', 'Checks report numbers every 15 minutes (existing agent).'),
  ('control.uptime_heartbeat', 'control', 'uptime heartbeat', 'Control / COO', 'sub', 'off', TRUE, 'UPTIME_PING_URL', 'Pings an uptime monitor after a health check and after nightly QA.'),
  ('control.backup_drill', 'control', 'backup drill', 'Control / COO', 'sub', 'off', TRUE, NULL, 'scripts/verify_backup_restore.sh, run by hand once a week.'),
  ('calling', NULL, 'Calling Desk', 'Calling Desk', 'supervisor', 'off', TRUE, NULL, 'Groups the Calling Desk sub-agents.'),
  ('calling.lead_prioritizer', 'calling', 'lead prioritizer', 'Calling Desk', 'sub', 'rules', TRUE, 'AGENT_PRIORITIZER_ENABLED', 'Orders the calling lists (existing agent).'),
  ('calling.callback_enforcer', 'calling', 'callback enforcer', 'Calling Desk', 'sub', 'rules', TRUE, 'CALLBACK_REASON_REQUIRED', 'A callback needs a reason; overdue callbacks are highlighted.'),
  ('calling.call_truth_gate', 'calling', 'call truth gate', 'Calling Desk', 'sub', 'rules', TRUE, NULL, 'A call is connected only when there is talk time.'),
  ('calling.queue_guard', 'calling', 'queue guard', 'Calling Desk', 'sub', 'rules', TRUE, NULL, 'Keeps blacklisted and do-not-call numbers out of queues.'),
  ('audit', NULL, 'Call Audit / QA', 'Call Audit / QA', 'supervisor', 'off', TRUE, NULL, 'Groups the Call Audit / QA sub-agents.'),
  ('audit.transcriber', 'audit', 'transcriber', 'Call Audit / QA', 'sub', 'off', TRUE, 'AUDIO_QA_ENABLED', 'Turns recordings into redacted text on our own server.'),
  ('audit.qa_scorer', 'audit', 'qa scorer', 'Call Audit / QA', 'sub', 'off', TRUE, 'AUDIO_QA_ENABLED', 'Scores each call out of 100.'),
  ('audit.fatal_flagger', 'audit', 'fatal flagger', 'Call Audit / QA', 'sub', 'off', TRUE, 'AUDIO_QA_ENABLED', 'Flags suspected fake confirmation, health claim, wrong price, rudeness.'),
  ('audit.lexicon_learner', 'audit', 'lexicon learner', 'Call Audit / QA', 'sub', 'off', TRUE, NULL, 'Turns your Dismiss / Override into scoring rules.'),
  ('training', NULL, 'Advisor Training', 'Advisor Training', 'supervisor', 'off', TRUE, NULL, 'Groups the Advisor Training sub-agents.'),
  ('training.coaching_cards', 'training', 'coaching cards', 'Advisor Training', 'sub', 'off', TRUE, 'AUDIO_QA_ENABLED', 'One win, one fix, one line to say, each morning.'),
  ('training.clip_librarian', 'training', 'clip librarian', 'Advisor Training', 'sub', 'off', TRUE, 'AUDIO_QA_ENABLED', 'Proposes best and worst call excerpts for approval.'),
  ('training.certification', 'training', 'certification', 'Advisor Training', 'sub', 'off', TRUE, 'CERTIFICATION_GATE_ENABLED', 'Quiz that unlocks the certified badge.'),
  ('training.script_coach', 'training', 'script coach', 'Advisor Training', 'sub', 'off', FALSE, NULL, 'Not built: rewrites call scripts from results.'),
  ('channels', NULL, 'WhatsApp / Prepaid / Affiliate / IVR', 'WhatsApp / Prepaid / Affiliate / IVR', 'supervisor', 'off', TRUE, NULL, 'Groups the WhatsApp / Prepaid / Affiliate / IVR sub-agents.'),
  ('channels.wa_copy_advisor', 'channels', 'wa copy advisor', 'WhatsApp / Prepaid / Affiliate / IVR', 'sub', 'rules', TRUE, 'AGENT_WA_OPTIMIZER_ENABLED', 'Weekly WhatsApp suggestions (existing agent).'),
  ('channels.link_auditor', 'channels', 'link auditor', 'WhatsApp / Prepaid / Affiliate / IVR', 'sub', 'off', TRUE, 'WA_LINK_AUDIT_ENABLED', 'Checks payment and message links. Sends nothing.'),
  ('channels.ivr_rescue', 'channels', 'ivr rescue', 'WhatsApp / Prepaid / Affiliate / IVR', 'sub', 'rules', TRUE, 'IVR_MODE', 'Cancel / change key presses become a person’s callback (existing flow).'),
  ('channels.prepaid_affiliate_check', 'channels', 'prepaid affiliate check', 'WhatsApp / Prepaid / Affiliate / IVR', 'sub', 'off', TRUE, 'WA_LINK_AUDIT_ENABLED', 'Finds missing campaign tags and incentive mismatches.'),
  ('channels.ivr_audit', 'channels', 'ivr audit', 'WhatsApp / Prepaid / Affiliate / IVR', 'sub', 'off', TRUE, 'AUDIO_QA_ENABLED', 'IVR handling checks with recordings (always on screen); turned on here, also writes recordings out as text at night.'),
  ('channels.whatsapp_audit', 'channels', 'whatsapp audit', 'WhatsApp / Prepaid / Affiliate / IVR', 'sub', 'rules', TRUE, NULL, 'WhatsApp handling checks (always on screen).'),
  ('products', NULL, 'Multi-Product Config', 'Multi-Product Config', 'supervisor', 'off', TRUE, NULL, 'Groups the Multi-Product Config sub-agents.'),
  ('products.product_profiles', 'products', 'product profiles', 'Multi-Product Config', 'sub', 'off', TRUE, NULL, 'Rubric and words per product.'),
  ('products.rubric_editor', 'products', 'rubric editor', 'Multi-Product Config', 'sub', 'off', FALSE, NULL, 'Not built: edit the rubric on screen (today: the API).'),
  ('products.price_guard', 'products', 'price guard', 'Multi-Product Config', 'sub', 'off', TRUE, 'AUDIO_QA_ENABLED', 'Compares the price said on a call with the order total.'),
  ('products.new_sku_onboarding', 'products', 'new sku onboarding', 'Multi-Product Config', 'sub', 'off', FALSE, NULL, 'Not built: guided set-up for a new product.')
  ON CONFLICT (key) DO NOTHING;

CREATE TABLE IF NOT EXISTS call_transcripts (
  call_id TEXT PRIMARY KEY, order_id UUID, crm_agent_id UUID, engine TEXT NOT NULL, transcript_redacted TEXT NOT NULL, words INT NOT NULL DEFAULT 0,
  talk_secs INT NOT NULL DEFAULT 0, audio_metrics_json JSONB, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
CREATE TABLE IF NOT EXISTS call_qa_scores (
  id BIGSERIAL PRIMARY KEY, call_id TEXT NOT NULL UNIQUE, order_id UUID, crm_agent_id UUID, score INT NOT NULL, passed BOOLEAN NOT NULL,
  items_json JSONB NOT NULL, audio_metrics_json JSONB, llm_review_json JSONB, review_status TEXT NOT NULL DEFAULT 'unreviewed' CHECK (review_status IN ('unreviewed','upheld','overridden')),
  reviewer TEXT, review_note TEXT, reviewed_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
CREATE INDEX IF NOT EXISTS call_qa_scores_agent_idx ON call_qa_scores (crm_agent_id, created_at DESC);
CREATE TABLE IF NOT EXISTS qa_flags (
  id BIGSERIAL PRIMARY KEY, call_id TEXT NOT NULL, order_id UUID, crm_agent_id UUID,
  flag_type TEXT NOT NULL CHECK (flag_type IN ('fake_confirm','medical_claim','wrong_price','rudeness','short_addr_missed','recording_notice_missed')),
  severity TEXT NOT NULL CHECK (severity IN ('fatal','warning')), phrase TEXT, evidence TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','upheld','dismissed')), resolved_by TEXT, resolved_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (call_id, flag_type));
CREATE INDEX IF NOT EXISTS qa_flags_open_idx ON qa_flags (order_id) WHERE status = 'open';
CREATE TABLE IF NOT EXISTS qa_lexicon_rules (
  id BIGSERIAL PRIMARY KEY, flag_type TEXT NOT NULL, phrase TEXT NOT NULL, action TEXT NOT NULL CHECK (action IN ('suppress','add')),
  active BOOLEAN NOT NULL DEFAULT TRUE, created_by TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), UNIQUE (flag_type, phrase, action));
CREATE TABLE IF NOT EXISTS coaching_cards (
  id BIGSERIAL PRIMARY KEY, crm_agent_id UUID NOT NULL, card_date DATE NOT NULL, win TEXT NOT NULL, fix TEXT NOT NULL, say_line TEXT NOT NULL,
  calls_scored INT NOT NULL DEFAULT 0, acked_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), UNIQUE (crm_agent_id, card_date));
CREATE TABLE IF NOT EXISTS training_library (
  id BIGSERIAL PRIMARY KEY, call_id TEXT NOT NULL UNIQUE, kind TEXT NOT NULL CHECK (kind IN ('best','worst')), excerpt TEXT NOT NULL, score INT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending_approval' CHECK (status IN ('pending_approval','approved','rejected')), approved_by TEXT, approved_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
CREATE TABLE IF NOT EXISTS training_certifications (
  id BIGSERIAL PRIMARY KEY, crm_agent_id UUID NOT NULL, quiz_score INT NOT NULL, fatal_errors INT NOT NULL, passed BOOLEAN NOT NULL, answers JSONB, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
CREATE TABLE IF NOT EXISTS wa_link_audits (
  id BIGSERIAL PRIMARY KEY, run_id TEXT NOT NULL, kind TEXT NOT NULL, source TEXT, url TEXT, http_status INT, problem TEXT NOT NULL, detail TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
CREATE INDEX IF NOT EXISTS wa_link_audits_run_idx ON wa_link_audits (created_at DESC);
