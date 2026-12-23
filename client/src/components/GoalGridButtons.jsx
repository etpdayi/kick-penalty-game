import React from 'react';

export const GOAL_ZONES = [
  { id: 1, label: 'Üst Sol' },
  { id: 2, label: 'Üst Orta' },
  { id: 3, label: 'Üst Sağ' },
  { id: 4, label: 'Alt Sol' },
  { id: 5, label: 'Alt Orta' },
  { id: 6, label: 'Alt Sağ' },
];

export default function GoalGridButtons({
  onSelect,
  disabled = false,
  selectedZone = null,
  hideSelection = false,
  compact = false,
}) {
  return (
    <div className="goal-grid-frame">
      <div className="goal-grid">
        {GOAL_ZONES.map((zone) => {
          const isSelected = !hideSelection && selectedZone === zone.id;
          return (
            <button
              key={zone.id}
              type="button"
              disabled={disabled}
              className={`goal-zone-btn ${compact ? 'compact' : ''} ${
                isSelected ? 'selected' : ''
              }`}
              onClick={() => onSelect(zone.id)}
            >
              <span className="goal-zone-num tabular">{zone.id}</span>
              <span className="goal-zone-label">{zone.label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
