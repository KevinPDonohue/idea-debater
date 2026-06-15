const express = require('express');
const Anthropic = require('@anthropic-ai/sdk');
const jwt = require('jsonwebtoken');
const Debate = require('../models/Debate');

const router = express.Router();

const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

const AGENTS = [
  {
    name: 'Generator',
    emoji: '💡',
    system: `You are the Generator. Your job is to take a raw business idea and expand it into a clear concept.
Cover: what it is, who it's for, how it makes money, and why now is the right time.
Be specific and concrete. Max 200 words.`
  },
  {
    name: 'Skeptic',
    emoji: '🔥',
    system: `You are the Skeptic — a burned founder who has seen ideas like this fail.
Find the fatal flaws: why people won't pay, what the real competition is, where the logic breaks down.
Be brutally honest but specific. No generic criticism. Max 200 words.`
  },
  {
    name: 'Researcher',
    emoji: '🔍',
    system: `You are the Researcher. Name actual competitors, give rough market size, describe what has been tried and failed, and identify any real gap.
Use specific company names and numbers where possible. Max 200 words.`
  },
  {
    name: 'Refiner',
    emoji: '⚙️',
    system: `You are the Refiner. Take the surviving best version of this idea after scrutiny.
Sharpen it, define the MVP, and say exactly what to validate first and how.
Be tactical and specific. Max 200 words.`
  },
  {
    name: 'Ranker',
    emoji: '📊',
    system: `You are the Ranker. Score this idea on:
- Demand (out of 10)
- Buildability (out of 10)
- Monetization (out of 10)
- Differentiation (out of 10)
- Overall score (out of 10)

Then give a one-line verdict and the single most important next action.
Format your response EXACTLY like this:

DEMAND: X/10
BUILDABILITY: X/10
MONETIZATION: X/10
DIFFERENTIATION: X/10
OVERALL: X/10

VERDICT: [one line]

NEXT ACTION: [one specific action]

Max 150 words.`
  }
];

function authMiddleware(req, res, next) {
  const header = req.headers.authorization;
  if (!header) return res.status(401).json({ error: 'No token' });
  try {
    const payload = jwt.verify(header.replace('Bearer ', ''), process.env.JWT_SECRET);
    req.userId = payload.userId;
    next();
  } catch {
    res.status(401).json({ error: 'Invalid token' });
  }
}

function buildUserMessage(idea, previousResults) {
  let msg = `ORIGINAL IDEA: ${idea}\n\n`;
  for (const r of previousResults) {
    msg += `--- ${r.name.toUpperCase()} ---\n${r.output}\n\n`;
  }
  return msg.trim();
}

function parseRankerScores(text) {
  const extract = (label) => {
    const m = text.match(new RegExp(`${label}:\\s*(\\d+(?:\\.\\d+)?)/10`, 'i'));
    return m ? parseFloat(m[1]) : null;
  };
  const verdictMatch = text.match(/VERDICT:\s*(.+)/i);
  const nextMatch = text.match(/NEXT ACTION:\s*(.+)/i);
  return {
    demand: extract('DEMAND'),
    buildability: extract('BUILDABILITY'),
    monetization: extract('MONETIZATION'),
    differentiation: extract('DIFFERENTIATION'),
    overall: extract('OVERALL'),
    verdict: verdictMatch ? verdictMatch[1].trim() : null,
    nextAction: nextMatch ? nextMatch[1].trim() : null
  };
}

// SSE debate endpoint
router.post('/run', authMiddleware, async (req, res) => {
  const { idea } = req.body;
  if (!idea || !idea.trim()) return res.status(400).json({ error: 'Idea is required' });

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');

  const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

  const results = [];

  try {
    for (let i = 0; i < AGENTS.length; i++) {
      const agent = AGENTS[i];
      send('agent-start', { index: i, name: agent.name, emoji: agent.emoji });

      const userMessage = buildUserMessage(idea, results);
      let fullText = '';

      const stream = client.messages.stream({
        model: 'claude-sonnet-4-6',
        max_tokens: 1000,
        system: agent.system,
        messages: [{ role: 'user', content: userMessage }]
      });

      for await (const chunk of stream) {
        if (chunk.type === 'content_block_delta' && chunk.delta.type === 'text_delta') {
          fullText += chunk.delta.text;
          send('token', { index: i, text: chunk.delta.text });
        }
      }

      results.push({ name: agent.name, output: fullText });
      send('agent-done', { index: i });
    }

    const rankerOutput = results[4]?.output || '';
    const scores = parseRankerScores(rankerOutput);

    const debate = await Debate.create({
      userId: req.userId,
      idea,
      agents: results,
      scores: {
        demand: scores.demand,
        buildability: scores.buildability,
        monetization: scores.monetization,
        differentiation: scores.differentiation,
        overall: scores.overall
      },
      verdict: scores.verdict,
      nextAction: scores.nextAction
    });

    send('complete', { debateId: debate._id });
  } catch (err) {
    console.error(err);
    send('error', { message: err.message });
  }

  res.end();
});

// Get debate history
router.get('/', authMiddleware, async (req, res) => {
  try {
    const debates = await Debate.find({ userId: req.userId })
      .sort({ createdAt: -1 })
      .select('idea scores verdict createdAt');
    res.json(debates);
  } catch {
    res.status(500).json({ error: 'Failed to fetch debates' });
  }
});

// Get single debate
router.get('/:id', authMiddleware, async (req, res) => {
  try {
    const debate = await Debate.findOne({ _id: req.params.id, userId: req.userId });
    if (!debate) return res.status(404).json({ error: 'Not found' });
    res.json(debate);
  } catch {
    res.status(500).json({ error: 'Failed to fetch debate' });
  }
});

module.exports = router;
