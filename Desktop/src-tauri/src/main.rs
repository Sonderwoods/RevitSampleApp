// Cloudburst desktop: hosts Web/ (sample gallery, live instant model, dynamic runs, all on the WebAssembly engine)
// in a native window. DHM terrain and OpenStreetMap context (Overpass) are downloaded here in Rust, so there are no
// browser CORS limits and no local server.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

const DATAFORDELER: &str = "https://wcs.datafordeler.dk/DHMNedboer/dhm_wcs/1.0.0/WCS";
const DATAFORSYNINGEN: &str = "https://api.dataforsyningen.dk/dhm_wcs_DAF";
/// Public Overpass API instances, tried in order (same list as Web/js/sources/osm.js and Web/serve.py).
const OVERPASS: [&str; 4] = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
];

/// GET a DHM WCS request. `query` is the full query string built by the front end (including the key).
/// Returns the raw GeoTIFF bytes, or an error text with the HTTP status and server message.
#[tauri::command]
async fn fetch_dhm(provider: String, query: String) -> Result<tauri::ipc::Response, String> {
    let base = if provider == "dataforsyningen" { DATAFORSYNINGEN } else { DATAFORDELER };
    let url = format!("{base}?{query}");
    let bytes = tauri::async_runtime::spawn_blocking(move || -> Result<Vec<u8>, String> {
        let agent = ureq::AgentBuilder::new().timeout(std::time::Duration::from_secs(180)).user_agent("cloudburst-desktop/0.1").build();
        match agent.get(&url).call() {
            Ok(resp) => {
                let mut buf = Vec::new();
                std::io::Read::read_to_end(&mut resp.into_reader(), &mut buf).map_err(|e| e.to_string())?;
                Ok(buf)
            }
            Err(ureq::Error::Status(code, resp)) => {
                let body = resp.into_string().unwrap_or_default();
                Err(format!("HTTP {code}: {}", body.chars().take(400).collect::<String>()))
            }
            Err(e) => Err(format!("network error: {e}")),
        }
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(tauri::ipc::Response::new(bytes))
}

/// POST an Overpass QL query (buildings, land cover, roads, bridges for the site box) to the first public Overpass
/// instance that answers. Returns the JSON text. Only the fixed endpoints above are reachable.
#[tauri::command]
async fn fetch_overpass(query: String) -> Result<String, String> {
    if query.len() > 20_000 || !query.starts_with("[out:json]") {
        return Err("unexpected Overpass query".into());
    }
    tauri::async_runtime::spawn_blocking(move || -> Result<String, String> {
        let agent = ureq::AgentBuilder::new().timeout(std::time::Duration::from_secs(90)).user_agent("cloudburst-desktop/0.1").build();
        let mut last = String::from("no endpoint");
        for url in OVERPASS {
            match agent.post(url).send_form(&[("data", query.as_str())]) {
                Ok(resp) => match resp.into_string() {
                    Ok(text) if text.trim_start().starts_with('{') => return Ok(text),
                    Ok(_) => last = format!("{url}: not JSON (server busy?)"),
                    Err(e) => last = format!("{url}: {e}"),
                },
                Err(ureq::Error::Status(code, _)) => last = format!("{url}: HTTP {code}"),
                Err(e) => last = format!("{url}: {e}"),
            }
        }
        Err(last)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn main() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![fetch_dhm, fetch_overpass])
        .run(tauri::generate_context!())
        .expect("error while running Cloudburst");
}
