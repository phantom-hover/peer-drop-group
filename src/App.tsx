import { HardDrive, ShieldCheck } from 'lucide-react'

function App() {
  return (
    <main className="flex min-h-screen items-center justify-center p-6">
      <div className="w-full max-w-md rounded-xl border border-neutral-200 bg-white p-6 shadow-sm">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-emerald-600 text-white">
            <HardDrive className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-lg font-semibold text-neutral-900">
              PeerDrop Group
            </h1>
            <p className="text-sm text-neutral-500">
              Project scaffold initialized
            </p>
          </div>
        </div>
        <div className="mt-4 flex items-center gap-2 rounded-lg bg-neutral-50 px-3 py-2 text-xs text-neutral-600">
          <ShieldCheck className="h-4 w-4 text-emerald-600" />
          <span>
            Vite + React + TypeScript + Tailwind CSS + Lucide + Trystero ready.
          </span>
        </div>
      </div>
    </main>
  )
}

export default App
