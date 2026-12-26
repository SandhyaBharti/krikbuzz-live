import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import FanChatPanel from '../src/chat/FanChatPanel';
import '../src/style.css';

const user = { id: 'fixture-fan', name: 'Fixture fan' };
window.chatHarness = { requests: [] };

function Fixture() {
  const [matchId, setMatchId] = useState('demo');
  const [events, setEvents] = useState([]);
  window.chatHarness.switchMatch = id => { setEvents([]); setMatchId(id); };
  window.chatHarness.live = message => setEvents(current => [...current, message]);
  return <BrowserRouter><main className="mx-auto max-w-xl">
    <FanChatPanel matchId={matchId} user={user} chatEvents={events} />
  </main></BrowserRouter>;
}

createRoot(document.getElementById('root')).render(<Fixture />);
