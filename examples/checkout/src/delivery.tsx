import '@fontsource/inter/latin-400.css'
import '@fontsource/inter/latin-700.css'
import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import './delivery.css'

const SPEEDS = ['Standard delivery', 'Express delivery', 'Pick up in store']

function DeliveryOptions() {
  const [speed, setSpeed] = useState(SPEEDS[0])
  return (
    <fieldset className="space-y-3">
      <legend className="mb-2 font-bold">Delivery speed</legend>
      {SPEEDS.map((name) => (
        <label key={name} className="flex items-center gap-3 rounded-lg border border-slate-300 p-4 pl-6 transition hover:bg-sky-50 has-checked:border-sky-600 has-checked:ring-2 has-checked:ring-sky-200">
          <input type="radio" name="speed" className="size-4 accent-sky-600" checked={speed === name} onChange={() => setSpeed(name)} />
          <span>{name}</span>
        </label>
      ))}
    </fieldset>
  )
}

function RouteMap() {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const ctx = ref.current!.getContext('2d')!
    ctx.fillStyle = '#dbeafe'
    ctx.fillRect(0, 0, 320, 160)
    ctx.strokeStyle = '#0369a1'
    ctx.lineWidth = 5
    ctx.beginPath()
    ctx.moveTo(20, 130)
    ctx.bezierCurveTo(110, 10, 180, 170, 300, 30)
    ctx.stroke()
  }, [])
  return <canvas ref={ref} width={320} height={160} className="my-6 rounded-lg shadow-md" />
}

createRoot(document.getElementById('root')!).render(
  <main className="mx-auto mt-10 max-w-2xl rounded-xl bg-white p-8 pt-4 font-sans text-slate-800 shadow-xl">
    <h1 className="my-4 bg-linear-to-r from-sky-700 to-indigo-600 bg-clip-text text-3xl font-bold text-transparent">Delivery</h1>
    <DeliveryOptions />
    <RouteMap />
    <label className="flex items-center gap-3">
      <input type="checkbox" className="size-4 accent-sky-600" />
      Leave it at the door
    </label>
    <a href="/details.html" className="mt-6 inline-block rounded-lg bg-sky-700 px-5 py-3 font-bold text-white hover:bg-sky-900">
      Enter your details
    </a>
  </main>,
)
