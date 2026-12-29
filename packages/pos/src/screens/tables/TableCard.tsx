import { formatBaht, type OrderView } from '@pos/shared';
import { IconUsers, IconX } from '../../Icons.tsx';
import type { TableViewModel, ViewDensity } from './types.ts';

interface TableCardProps {
  vm: TableViewModel;
  density: ViewDensity;
  editMode: boolean;
  busy: boolean;
  onTap: () => void;
  onRemove: () => void;
}

export function TableCard({ vm, density, editMode, busy, onTap, onRemove }: TableCardProps) {
  const { table, state, primaryOrder, seated, free, reserved, unsent, totalSatang, guestCount } = vm;

  const statusText = unsent ? 'รอส่งครัว' : seated ? 'กำลังทาน' : reserved ? 'จองแล้ว' : 'ว่าง';

  const ariaSummary = seated
    ? `โต๊ะ ${table.label} ${statusText}${guestCount !== null ? ` ${guestCount} ท่าน` : ''} ยอด ${formatBaht(totalSatang)} บาท`
    : reserved && state?.reserved_name
      ? `โต๊ะ ${table.label} จองแล้ว คุณ${state.reserved_name}${state.reserved_time ? ` เวลา ${state.reserved_time}` : ''}`
      : `โต๊ะ ${table.label} ${statusText}`;

  const cardClasses = [
    'table-card',
    density === 'compact' ? 'compact' : '',
    seated ? 'seated' : reserved ? 'reserved' : 'free',
    unsent ? 'unsent' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div className="table-wrap">
      <button className={cardClasses} onClick={onTap} disabled={busy} aria-label={ariaSummary}>
        {density === 'compact' ? (
          <>
            <div className="tc-top compact">
              <span className="tc-label">{table.label}</span>
              {unsent ? (
                <span className="tc-dot warn" title="รอส่งครัว" />
              ) : seated ? (
                <span className="tc-dot ok" title="กำลังทาน" />
              ) : reserved ? (
                <span className="tc-dot reserved" title="จองแล้ว" />
              ) : null}
            </div>
            {seated && primaryOrder ? (
              <div className="tc-compact-foot">
                <span className="tc-total num">฿{formatBaht(totalSatang)}</span>
                {guestCount !== null && (
                  <span className="tc-guests">
                    <IconUsers size={11} />
                    {guestCount}
                  </span>
                )}
              </div>
            ) : reserved ? (
              <div className="tc-compact-reserved">{state?.reserved_time || state?.reserved_name || 'จองแล้ว'}</div>
            ) : (
              <div className="tc-compact-free">ว่าง</div>
            )}
          </>
        ) : (
          <>
            <div className="tc-top">
              <span className="tc-label">{table.label}</span>
              {unsent ? (
                <span className="tc-pill warn">รอส่งครัว</span>
              ) : seated ? (
                <span className="tc-pill ok">กำลังทาน</span>
              ) : reserved ? (
                <span className="tc-pill reserved">จองแล้ว</span>
              ) : (
                <span className="tc-status-free">ว่าง</span>
              )}
            </div>
            {seated && primaryOrder ? (
              <div className="tc-body">
                <div className="tc-meta">
                  <span>#{primaryOrder.order_no}</span>
                  {guestCount !== null && (
                    <span className="tc-guests">
                      <IconUsers size={13} />
                      {guestCount}
                    </span>
                  )}
                </div>
                <div className="tc-total num">฿{formatBaht(totalSatang)}</div>
              </div>
            ) : reserved ? (
              <div className="tc-body">
                <div className="tc-res-name">{state?.reserved_name ?? 'จองโต๊ะ'}</div>
                <div className="tc-meta">
                  <span>{state?.reserved_time ? `เวลา ${state.reserved_time}` : 'รอรับลูกค้า'}</span>
                  {state?.reserved_guests && (
                    <span className="tc-guests">
                      <IconUsers size={12} />
                      {state.reserved_guests}
                    </span>
                  )}
                </div>
              </div>
            ) : (
              <div className="tc-empty-hint">{editMode ? 'โต๊ะว่าง' : 'ว่าง'}</div>
            )}
          </>
        )}
      </button>

      {editMode && free && (
        <button
          className="table-del"
          onClick={onRemove}
          disabled={busy}
          title="ลบโต๊ะ"
          aria-label={`ลบโต๊ะ ${table.label}`}
        >
          <IconX size={14} />
        </button>
      )}
    </div>
  );
}

interface TakeawayCardProps {
  order: OrderView;
  density: ViewDensity;
  onOpen: () => void;
}

export function TakeawayCard({ order, density, onOpen }: TakeawayCardProps) {
  const unsent = order.items.some((i) => i.sent_at === null);
  const itemCount = order.items.filter((i) => i.kitchen_status !== 'voided').length;

  return (
    <button
      className={`table-card seated ${density === 'compact' ? 'compact' : ''} ${unsent ? 'unsent' : ''}`}
      onClick={onOpen}
    >
      <div className={`tc-top ${density === 'compact' ? 'compact' : ''}`}>
        <span className="tc-label">#{order.order_no}</span>
        {density === 'compact' ? (
          <span className={`tc-dot ${unsent ? 'warn' : 'ok'}`} />
        ) : unsent ? (
          <span className="tc-pill warn">รอส่งครัว</span>
        ) : (
          <span className="tc-pill ok">กลับบ้าน</span>
        )}
      </div>
      {density === 'compact' ? (
        <div className="tc-compact-foot">
          <span className="tc-total num">฿{formatBaht(order.total_satang)}</span>
          <span className="tc-mini-tag">{itemCount} รายการ</span>
        </div>
      ) : (
        <div className="tc-body">
          <div className="tc-meta">
            <span>{itemCount} รายการ</span>
          </div>
          <div className="tc-total num">฿{formatBaht(order.total_satang)}</div>
        </div>
      )}
    </button>
  );
}
