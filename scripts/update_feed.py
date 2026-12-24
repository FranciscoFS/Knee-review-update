import os
import json
import html
import urllib.request
import urllib.parse
import urllib.error
from datetime import datetime, timedelta
import time
import smtplib
import ssl
from email.message import EmailMessage

GEMINI_API_KEY = os.environ.get("GEMINI_API_KEY", "").strip().strip('"').strip("'")
GEMINI_MODEL = os.environ.get("GEMINI_MODEL", "gemini-helium").strip()
PUBMED_BASE = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils'

CATEGORY_LABELS = {
    "acl": "ACL",
    "meniscus": "Meniscus",
    "arthroplasty": "Arthroplasty / TKA",
    "cartilage": "Cartilage",
    "patellofemoral": "Patellofemoral",
    "other": "General Knee",
}

RESPONSE_SCHEMA = {
    "type": "ARRAY",
    "items": {
        "type": "OBJECT",
        "properties": {
            "id": {"type": "STRING"},
            "is_knee_related": {"type": "BOOLEAN"},
            "study_type": {"type": "STRING"},
            "evidence_level": {
                "type": "STRING",
                "enum": [
                    "Level I",
                    "Level II",
                    "Level III",
                    "Level IV",
                    "Level V",
                    "Basic Science",
                    "N/A",
                ],
            },
            "relevance_score": {"type": "INTEGER"},
            "abstract_summary": {"type": "STRING"},
            "key_findings": {
                "type": "ARRAY",
                "items": {"type": "STRING"},
            },
            "clinical_implication": {"type": "STRING"},
            "limitations": {"type": "STRING"},
            "category_id": {
                "type": "STRING",
                "enum": [
                    "acl",
                    "meniscus",
                    "arthroplasty",
                    "cartilage",
                    "patellofemoral",
                    "other",
                ],
            },
        },
        "required": [
            "id",
            "is_knee_related",
            "study_type",
            "evidence_level",
            "relevance_score",
            "abstract_summary",
            "key_findings",
            "clinical_implication",
            "limitations",
            "category_id",
        ],
    },
}

TARGET_JOURNALS = [
    '"Am J Sports Med"[Journal]',
    '"Knee Surg Sports Traumatol Arthrosc"[Journal]',
    '"J ISAKOS"[Journal]',
    '"Knee"[Journal]',
    '"Nature"[Journal]',
    '"Lancet"[Journal]',
    '"J Bone Joint Surg Am"[Journal]',
    '"J Bone Jt Infect"[Journal]',
    '"J Am Acad Orthop Surg"[Journal]'
]

KNEE_SURGERY_QUERY = (
    '("knee"[Title/Abstract] '
    'OR "anterior cruciate ligament"[Title/Abstract] OR "ACL"[Title/Abstract] '
    'OR "posterior cruciate ligament"[Title/Abstract] OR "PCL"[Title/Abstract] '
    'OR "medial collateral ligament"[Title/Abstract] OR "posterolateral corner"[Title/Abstract] '
    'OR "meniscus"[Title/Abstract] OR "meniscal"[Title/Abstract] '
    'OR "patellofemoral"[Title/Abstract] OR "patella"[Title/Abstract] OR "patellar"[Title/Abstract] OR "MPFL"[Title/Abstract] '
    'OR "trochlear"[Title/Abstract] OR "trochleoplasty"[Title/Abstract] '
    'OR "tibial plateau"[Title/Abstract] OR "tibial tubercle"[Title/Abstract] '
    'OR "distal femur"[Title/Abstract] OR "distal femoral"[Title/Abstract] '
    'OR "total knee"[Title/Abstract] OR "TKA"[Title/Abstract] OR "UKA"[Title/Abstract] '
    'OR "unicompartmental"[Title/Abstract] OR "high tibial osteotomy"[Title/Abstract] OR "HTO"[Title/Abstract])'
)

def categorize_paper_fallback(title):
    lower_title = title.lower()
    if 'acl' in lower_title or 'anterior cruciate' in lower_title: return {'id': 'acl', 'label': 'ACL'}
    if 'meniscus' in lower_title or 'meniscal' in lower_title: return {'id': 'meniscus', 'label': 'Meniscus'}
    if 'arthroplasty' in lower_title or 'replacement' in lower_title or 'tka' in lower_title: return {'id': 'arthroplasty', 'label': 'Arthroplasty / TKA'}
    if 'cartilage' in lower_title or 'chondral' in lower_title: return {'id': 'cartilage', 'label': 'Cartilage'}
    if 'patell' in lower_title or 'pfj' in lower_title: return {'id': 'patellofemoral', 'label': 'Patellofemoral'}
    return {'id': 'other', 'label': 'General Knee'}

def fetch_pubmed_ids(start_date, end_date):
    journal_query = f"({' OR '.join(TARGET_JOURNALS)})"
    full_query = f"{journal_query} AND {KNEE_SURGERY_QUERY}"
    date_filter = f' AND ("{start_date}"[Date - Publication] : "{end_date}"[Date - Publication])'
    full_query += date_filter

    url = f"{PUBMED_BASE}/esearch.fcgi?db=pubmed&retmode=json&retmax=50&sort=date&term={urllib.parse.quote(full_query)}"
    req = urllib.request.Request(url)
    with urllib.request.urlopen(req) as response:
        data = json.loads(response.read().decode())
        return data.get('esearchresult', {}).get('idlist', [])

def fetch_pubmed_details_and_abstracts(ids):
    if not ids: return []
    
    # eSummary for metadata
    summary_url = f"{PUBMED_BASE}/esummary.fcgi?db=pubmed&retmode=json&id={','.join(ids)}"
    req = urllib.request.Request(summary_url)
    papers = []
    with urllib.request.urlopen(req) as response:
        summary_data = json.loads(response.read().decode())
        for pid in ids:
            details = summary_data.get('result', {}).get(pid)
            if not details: continue
            authors = ', '.join([a['name'] for a in details.get('authors', [])]) if details.get('authors') else 'Unknown Authors'
            papers.append({
                'id': pid,
                'title': details.get('title', ''),
                'authors': authors,
                'journal': details.get('source', ''),
                'date': details.get('pubdate', ''),
                'link': f"https://pubmed.ncbi.nlm.nih.gov/{pid}/",
                'abstract': ''
            })

    # eFetch for abstracts (Text format)
    for paper in papers:
        try:
            fetch_url = f"{PUBMED_BASE}/efetch.fcgi?db=pubmed&id={paper['id']}&retmode=text&rettype=abstract"
            req = urllib.request.Request(fetch_url)
            with urllib.request.urlopen(req) as response:
                text = response.read().decode().strip()
                # Remove author affiliations if they exist to clean it up, but keep the abstract!
                if "Author information:" in text:
                    parts = text.split("Author information:")
                    head = parts[0]
                    # The rest contains affiliations, then a double newline, then the abstract
                    tail = parts[1]
                    if "\n\n" in tail:
                        abstract_body = tail.split("\n\n", 1)[1]
                        text = head + "\n\n" + abstract_body
                paper['abstract'] = text
        except Exception as e:
            print(f"Failed to fetch abstract for {paper['id']}: {e}")
        # Add a tiny delay to avoid PubMed 429 Too Many Requests
        time.sleep(0.35)
            
    return papers

def _apply_fallback_fields(paper, summary_msg):
    paper['is_knee_related'] = True
    paper['ai_summary'] = summary_msg
    paper['ai_relevance'] = 5
    paper['ai_study_type'] = "Unknown Study Type"
    paper['ai_evidence_level'] = ""
    paper['ai_key_findings'] = []
    paper['ai_clinical_implication'] = ""
    paper['ai_limitations'] = ""
    paper['category'] = categorize_paper_fallback(paper['title'])


def _extract_response_text(res_data):
    candidates = res_data.get('candidates') or []
    if not candidates:
        raise ValueError("No candidates returned by Gemini API")
    parts = candidates[0].get('content', {}).get('parts') or []
    text_parts = [
        part.get('text', '')
        for part in parts
        if not part.get('thought') and part.get('text')
    ]
    if not text_parts:
        raise ValueError("No non-thought text parts returned by Gemini API")
    text_response = "\n".join(text_parts).strip()
    if text_response.startswith("```"):
        text_response = text_response.replace("```json", "").replace("```", "").strip()
    return text_response


def _build_review_prompt(batch):
    prompt = """You are a fellowship-trained Orthopaedic Knee Surgeon and peer reviewer for JBJS/AJSM.
Analyze each paper's title and abstract for a practicing knee surgeon. Be clinically precise, quantitative, and critical—never write layperson simplifications or generic filler ("this study highlights", "further research is needed"). Never invent numbers not present in the abstract.

Return a JSON array with one object per input paper, preserving the exact input "id":
- "id": exact paper ID string.
- "is_knee_related": boolean. Set true ONLY if the paper's primary focus is knee surgery/pathology (knee joint, ACL/PCL/MCL/LCL/ALL/PLC, meniscus, patellofemoral, knee cartilage, knee osteotomy, TKA/UKA, distal femur or tibial plateau around the knee, or a combined hip-and-knee study with substantial knee-specific outcomes). Set false if the paper is primarily about the hip (THA, FAI, femoral neck/head, acetabulum), ankle/foot, shoulder, spine, diaphyseal shaft fractures, or non-knee topics that only mention the knee in passing.
- "study_type": concise design label (e.g. "Randomized Controlled Trial", "Systematic Review & Meta-analysis", "Prospective Cohort", "Retrospective Cohort", "Case-Control", "Cadaveric Biomechanical", "Animal / Basic Science", "Technical Note", "Case Report").
- "evidence_level": AAOS/JBJS level ("Level I", "Level II", "Level III", "Level IV", "Level V", "Basic Science", or "N/A").
- "relevance_score": integer 1-10 measuring actual clinical and scientific relevance to a knee surgeon—NOT just study design (evidence_level already captures study design). Do NOT cap or penalize biomechanical, cadaveric, or basic-science studies solely for study type, and do NOT automatically award 8-10 to routine clinical cohorts or meta-analyses with weak/incremental conclusions. Use the full 1-10 scale:
  * 9-10: High-impact or practice-informing knee paper—directly informs surgical indications, anatomy/biomechanics guiding technique, graft/implant selection, rehabilitation, or complication prevention (whether clinical trial, comparative study, meta-analysis, or landmark biomechanical/cadaveric/basic-science study).
  * 7-8: Clinically or scientifically meaningful knee paper—solid findings, useful technique refinement, diagnostic/prognostic insight, or impactful biomechanical/translational work worth a knee surgeon's attention.
  * 5-6: Moderate relevance—incremental findings, routine descriptive/retrospective series with limited novelty, narrative reviews without major new takeaways, or basic science with indirect clinical applicability.
  * 3-4: Low relevance—very narrow scope, redundant/weakly powered work, administrative/volume/cost forecasts with minimal clinical utility, or early basic science far from clinical translation.
  * 1-2: Off-topic/non-knee papers that slipped past PubMed filters (e.g. hip, femoral shaft, ankle, tibial plafond, non-orthopaedic) or isolated case reports without broader surgical lessons.
- "abstract_summary": 2 crisp clinical sentences summarizing population/intervention, concrete quantitative outcomes reported in the abstract (n, follow-up, %, OR/RR, p-values when present), and the clinical bottom line.
- "key_findings": 2-3 concise bullet-style strings with the primary quantitative results from the abstract (or qualitative primary results if no numbers are given).
- "clinical_implication": 1 concrete sentence on how a knee surgeon should apply this in clinic or the OR (or state clearly if not ready to change practice).
- "limitations": 1 concrete sentence noting the main methodological caveat (e.g. retrospective bias, small n, short follow-up, cadaveric model, missing control group, or abstract-only detail).
- "category_id": single best topic among "acl", "meniscus", "arthroplasty", "cartilage", "patellofemoral", or "other".

Papers:"""
    for p in batch:
        prompt += f"\n\nID: {p['id']}\nTitle: {p['title']}\nAbstract: {p['abstract']}"
    return prompt


def analyze_with_gemini(papers):
    if not GEMINI_API_KEY:
        print("No GEMINI_API_KEY found, using fallback categorization without AI summaries.")
        for p in papers:
            _apply_fallback_fields(p, "AI summary not available.")
        return papers

    print(f"Analyzing {len(papers)} papers with AI ({GEMINI_MODEL})...")
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{GEMINI_MODEL}:generateContent"
    headers = {
        'Content-Type': 'application/json',
        'x-goog-api-key': GEMINI_API_KEY,
    }

    batch_size = 8
    max_retries = 3
    for i in range(0, len(papers), batch_size):
        batch = papers[i:i + batch_size]
        prompt = _build_review_prompt(batch)

        data = {
            "contents": [{"parts": [{"text": prompt}]}],
            "generationConfig": {
                "thinkingConfig": {
                    "thinkingLevel": "medium"
                },
                "responseMimeType": "application/json",
                "responseSchema": RESPONSE_SCHEMA,
            },
        }
        payload = json.dumps(data).encode('utf-8')

        ai_results = None
        for attempt in range(max_retries):
            req = urllib.request.Request(url, data=payload, headers=headers)
            try:
                with urllib.request.urlopen(req, timeout=90) as response:
                    res_data = json.loads(response.read().decode('utf-8'))
                    text_response = _extract_response_text(res_data)
                    ai_results = json.loads(text_response)
                    break
            except urllib.error.HTTPError as e:
                body = ""
                try:
                    body = e.read().decode('utf-8', errors='replace')
                except Exception:
                    pass
                print(f"HTTP {e.code} from Gemini for batch {i} (attempt {attempt + 1}/{max_retries}): {body[:400]}")
                if e.code in (429, 500, 502, 503, 504) and attempt < max_retries - 1:
                    retry_after = e.headers.get('Retry-After') if e.headers else None
                    wait_secs = int(retry_after) if retry_after and retry_after.isdigit() else 15 * (2 ** attempt)
                    time.sleep(wait_secs)
                else:
                    break
            except (urllib.error.URLError, TimeoutError, json.JSONDecodeError, ValueError) as e:
                print(f"Error calling Gemini for batch {i} (attempt {attempt + 1}/{max_retries}): {e}")
                if attempt < max_retries - 1:
                    time.sleep(15 * (2 ** attempt))
                else:
                    break
            except Exception as e:
                print(f"Unexpected error calling Gemini for batch {i}: {e}")
                break

        if isinstance(ai_results, list):
            results_by_id = {str(r.get('id', '')): r for r in ai_results if isinstance(r, dict)}
            for p in batch:
                result = results_by_id.get(str(p['id']))
                if result:
                    try:
                        score = int(result.get('relevance_score', 5))
                    except (TypeError, ValueError):
                        score = 5
                    score = max(1, min(10, score))

                    raw_findings = result.get('key_findings') or []
                    findings = [str(f).strip() for f in raw_findings if str(f).strip()][:3]

                    cat_id = result.get('category_id', 'other')
                    if cat_id not in CATEGORY_LABELS:
                        cat_id = 'other'

                    p['is_knee_related'] = bool(result.get('is_knee_related', True))
                    p['ai_study_type'] = str(result.get('study_type') or 'Unknown')
                    p['ai_evidence_level'] = str(result.get('evidence_level') or 'N/A')
                    p['ai_relevance'] = score
                    p['ai_summary'] = str(result.get('abstract_summary') or '')
                    p['ai_key_findings'] = findings
                    p['ai_clinical_implication'] = str(result.get('clinical_implication') or '')
                    p['ai_limitations'] = str(result.get('limitations') or '')
                    p['category'] = {
                        'id': cat_id,
                        'label': CATEGORY_LABELS[cat_id],
                    }
                else:
                    _apply_fallback_fields(p, "AI summary generated but ID mismatched.")
        else:
            for p in batch:
                if 'ai_summary' not in p:
                    _apply_fallback_fields(p, "AI summary failed.")

        # Respect 5 RPM free-tier limit between batches
        if i + batch_size < len(papers):
            time.sleep(13)

    filtered_papers = [p for p in papers if p.get('is_knee_related', True) is not False]
    excluded_count = len(papers) - len(filtered_papers)
    if excluded_count > 0:
        print(f"Excluded {excluded_count} non-knee papers based on AI filter.")

    return filtered_papers


def build_email_html(papers, end_str):
    top_papers = papers[:5]
    safe_end = html.escape(str(end_str))

    html_content = f"""
    <html>
      <body style="font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 640px; margin: 0 auto; padding: 20px;">
        <h2 style="color: #4f46e5; border-bottom: 2px solid #e5e7eb; padding-bottom: 10px;">Knee Surgery AI Review</h2>
        <p>Your weekly feed update for the week of <strong>{safe_end}</strong> is ready!</p>
        <p>Here are the top {len(top_papers)} most relevant papers of the week:</p>
    """

    for p in top_papers:
        relevance = p.get('ai_relevance', 5)
        category = html.escape(str(p.get('category', {}).get('label', 'General Knee')))
        title = html.escape(str(p.get('title', '')))
        journal = html.escape(str(p.get('journal', '')))
        study_type = html.escape(str(p.get('ai_study_type', '') or ''))
        evidence_level = html.escape(str(p.get('ai_evidence_level', '') or ''))
        summary = html.escape(str(p.get('ai_summary', '') or ''))
        implication = html.escape(str(p.get('ai_clinical_implication', '') or ''))
        limitations = html.escape(str(p.get('ai_limitations', '') or ''))
        findings = [html.escape(str(f)) for f in (p.get('ai_key_findings') or []) if str(f).strip()]
        link = html.escape(str(p.get('link', '#')), quote=True)

        meta_parts = [journal, f'<span style="color: #4f46e5; font-weight: bold;">{category}</span>']
        if evidence_level and evidence_level != 'N/A':
            meta_parts.append(evidence_level)
        if study_type and study_type not in ('Unknown', 'Unknown Study Type'):
            meta_parts.append(study_type)
        meta_parts.append(f"Relevance: <strong>{relevance}/10</strong>")

        findings_html = ""
        if findings:
            items = "".join(f"<li>{item}</li>" for item in findings)
            findings_html = f'<ul style="margin: 8px 0; padding-left: 20px; color: #374151;">{items}</ul>'

        implication_html = f'<p style="margin: 8px 0;"><strong>Clinical Implication:</strong> {implication}</p>' if implication else ""
        limitations_html = f'<p style="margin: 8px 0; font-size: 0.9em; color: #6b7280;"><strong>Caveat:</strong> {limitations}</p>' if limitations else ""

        html_content += f"""
        <div style="background: #f9fafb; border: 1px solid #e5e7eb; border-radius: 8px; padding: 15px; margin-bottom: 15px;">
            <h3 style="margin-top: 0; color: #111827;">{title}</h3>
            <p style="font-size: 0.88em; color: #6b7280; margin-top: -8px;">{' | '.join(meta_parts)}</p>
            <p style="margin: 8px 0;"><strong>Clinical Takeaway:</strong> {summary}</p>
            {findings_html}
            {implication_html}
            {limitations_html}
            <a href="{link}" style="color: #4f46e5; text-decoration: none; font-weight: bold;">Read on PubMed &rarr;</a>
        </div>
        """

    html_content += """
        <div style="margin-top: 30px; text-align: center;">
            <a href="https://franciscofs.github.io/Knee-review-update/" style="background-color: #4f46e5; color: white; padding: 12px 24px; text-decoration: none; border-radius: 6px; font-weight: bold; display: inline-block;">View Full Feed Online</a>
        </div>
      </body>
    </html>
    """
    return html_content


def send_email_summary(papers, end_str):
    email_user = os.environ.get("EMAIL_USERNAME", "").strip()
    email_pass = os.environ.get("EMAIL_PASSWORD", "").strip()
    
    if not email_user or not email_pass:
        print("No email credentials found, skipping email notification.")
        return
        
    print("Email credentials found. Generating email summary...")
    html_content = build_email_html(papers, end_str)
    
    msg = EmailMessage()
    msg['Subject'] = f"Knee Surgery AI Review - {end_str}"
    msg['From'] = email_user
    msg['To'] = email_user # Sending to self
    msg.set_content(f"Your weekly update is ready! Go to https://franciscofs.github.io/Knee-review-update/")
    msg.add_alternative(html_content, subtype='html')
    
    try:
        context = ssl.create_default_context()
        with smtplib.SMTP_SSL("smtp.gmail.com", 465, context=context) as server:
            server.login(email_user, email_pass)
            server.send_message(msg)
        print("Email sent successfully!")
    except Exception as e:
        print(f"Failed to send email: {e}")



def main():
    end_date_env = os.environ.get("END_DATE", "").strip()
    start_date_env = os.environ.get("START_DATE", "").strip()

    if start_date_env and end_date_env:
        start_str = start_date_env
        end_str = end_date_env
        print(f"Using custom date range from environment: {start_str} to {end_str}")
    else:
        end_date = datetime.now()
        start_date = end_date - timedelta(days=7)
        start_str = start_date.strftime("%Y/%m/%d")
        end_str = end_date.strftime("%Y/%m/%d")
        print(f"Using default 7-day date range: {start_str} to {end_str}")
        
    print(f"Fetching IDs from {start_str} to {end_str}...")
    ids = fetch_pubmed_ids(start_str, end_str)
    print(f"Found {len(ids)} papers.")
    
    papers = fetch_pubmed_details_and_abstracts(ids)
    papers = analyze_with_gemini(papers)
    
    # Sort by relevance score descending
    papers.sort(key=lambda x: x.get('ai_relevance', 0), reverse=True)
    
    # Save to public/data/weekly_feed.json and feed_YYYY-MM-DD.json
    output_dir = os.path.join(os.path.dirname(__file__), '..', 'public', 'data')
    os.makedirs(output_dir, exist_ok=True)
    
    # Generate historical filename
    date_formatted = end_str.replace('/', '-')
    history_filename = f"feed_{date_formatted}.json"
    history_path = os.path.join(output_dir, history_filename)
    
    with open(history_path, 'w', encoding='utf-8') as f:
        json.dump(papers, f, indent=2)
        
    # Also overwrite the default one for backward compatibility
    default_path = os.path.join(output_dir, 'weekly_feed.json')
    with open(default_path, 'w', encoding='utf-8') as f:
        json.dump(papers, f, indent=2)
        
    # Update feed_history.json
    history_index_path = os.path.join(output_dir, 'feed_history.json')
    feed_history = []
    if os.path.exists(history_index_path):
        try:
            with open(history_index_path, 'r', encoding='utf-8') as f:
                feed_history = json.load(f)
        except Exception:
            pass
            
    # Check if this date already exists to update it, or prepend it
    date_obj = datetime.strptime(end_str, "%Y/%m/%d")
    label = f"Week of {date_obj.strftime('%b %d, %Y')}"
    
    new_entry = {
        "date": date_formatted,
        "file": history_filename,
        "label": label
    }
    
    # Remove existing entry for the same date if it exists
    feed_history = [entry for entry in feed_history if entry.get("date") != date_formatted]
    # Add new entry at the top
    feed_history.insert(0, new_entry)
    
    # Sort history descending by date just to be safe
    feed_history.sort(key=lambda x: x.get("date", ""), reverse=True)
    
    with open(history_index_path, 'w', encoding='utf-8') as f:
        json.dump(feed_history, f, indent=2)
        
    print(f"Successfully saved {len(papers)} papers to {history_filename} and updated history.")
    
    # Try sending email
    send_email_summary(papers, end_str)

if __name__ == "__main__":
    main()
