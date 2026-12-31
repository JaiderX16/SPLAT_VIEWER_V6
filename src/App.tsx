import Home, { START_SCENE_URL } from './pages/Home'

const params = new URLSearchParams(window.location.search)
const nav = params.get('nav')
const framing = (() => { try { return JSON.parse(params.get('framing') ?? 'null') ?? undefined } catch { return undefined } })()

export default function App() {
  // Sin `src` abre la escena de inicio. Para probar modelos concretos: ?src=<url>&nav=interior&framing=<json del encuadre>&ui=0 (sin paneles).
  // nav=look (el antiguo Panorama) también abre en interior, para que los enlaces viejos sigan funcionando.
  return <Home showUI={params.get('ui') !== '0'} src={params.get('src') ?? START_SCENE_URL} initialNavigation={nav === 'interior' || nav === 'look' ? 'interior' : 'orbit'} framing={framing} />
}
