import type { ReactNode } from 'react'
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { DUFFS_PER_DASH } from '../../lib/consensus'
import type { FeedPayout } from '../../lib/staker'
import { Card } from '../ui'

/**
 * What the shares have paid out over time, cumulative. The points are the payouts themselves, not
 * buckets, so a quiet week reads as a flat stretch rather than as a gap in the data.
 */
export function PayoutsChart ({ feed }: { feed: FeedPayout[] }): ReactNode {
  const points = [...feed].reverse()
  let total = 0
  const data = points.map(payout => {
    total += payout.amount
    return {
      label: new Date(payout.at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
      dash: total / DUFFS_PER_DASH
    }
  })

  return (
    <Card>
      <div className='text-small font-bold'>Earned over time</div>
      <div className='mt-3 h-56'>
        <ResponsiveContainer width='100%' height='100%'>
          <AreaChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: -8 }}>
            <CartesianGrid strokeDasharray='3 3' vertical={false} stroke='#9ca3af' strokeOpacity={0.2} />
            <XAxis dataKey='label' tick={{ fontSize: 11 }} tickLine={false} axisLine={false} interval='preserveStartEnd' minTickGap={28} />
            <YAxis allowDecimals={false} tick={{ fontSize: 11 }} tickLine={false} axisLine={false} width={48} />
            <Tooltip formatter={value => [`${Number(value ?? 0).toLocaleString('en-US')} DASH`, 'Earned']} />
            <Area
              type='monotone'
              dataKey='dash'
              name='Earned'
              stroke='#1d4ed8'
              strokeWidth={2}
              fill='#1d4ed8'
              fillOpacity={0.12}
            />
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </Card>
  )
}