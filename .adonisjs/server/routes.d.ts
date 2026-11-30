import '@adonisjs/core/types/http'

type ParamValue = string | number | bigint | boolean

export type ScannedRoutes = {
  ALL: {
    'home': { paramsTuple?: []; params?: {} }
    'health': { paramsTuple?: []; params?: {} }
    'mcp': { paramsTuple: [ParamValue]; params: {'secret': ParamValue} }
    'agent_console.show': { paramsTuple: [ParamValue]; params: {'secret': ParamValue} }
    'agent_console.run': { paramsTuple: [ParamValue]; params: {'secret': ParamValue} }
    'meetups.show': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'meetups.claim': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'meetups.forget': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'meetups.start': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'meetups.propose': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'meetups.places': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'meetups.place_here': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'meetups.venues': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'meetups.status': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'meetups.state': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'meetups.vote': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'meetups.rsvp': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'meetups.choose': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'meetups.confirm': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'meetups.change_time': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'meetups.cancel': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
  }
  GET: {
    'home': { paramsTuple?: []; params?: {} }
    'health': { paramsTuple?: []; params?: {} }
    'mcp': { paramsTuple: [ParamValue]; params: {'secret': ParamValue} }
    'agent_console.show': { paramsTuple: [ParamValue]; params: {'secret': ParamValue} }
    'meetups.show': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'meetups.places': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'meetups.place_here': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'meetups.venues': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'meetups.status': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'meetups.state': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
  }
  HEAD: {
    'home': { paramsTuple?: []; params?: {} }
    'health': { paramsTuple?: []; params?: {} }
    'mcp': { paramsTuple: [ParamValue]; params: {'secret': ParamValue} }
    'agent_console.show': { paramsTuple: [ParamValue]; params: {'secret': ParamValue} }
    'meetups.show': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'meetups.places': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'meetups.place_here': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'meetups.venues': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'meetups.status': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'meetups.state': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
  }
  OPTIONS: {
    'mcp': { paramsTuple: [ParamValue]; params: {'secret': ParamValue} }
  }
  POST: {
    'mcp': { paramsTuple: [ParamValue]; params: {'secret': ParamValue} }
    'agent_console.run': { paramsTuple: [ParamValue]; params: {'secret': ParamValue} }
    'meetups.claim': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'meetups.forget': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'meetups.start': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'meetups.propose': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'meetups.vote': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'meetups.rsvp': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'meetups.choose': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'meetups.confirm': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'meetups.change_time': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'meetups.cancel': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
  }
  PUT: {
    'mcp': { paramsTuple: [ParamValue]; params: {'secret': ParamValue} }
  }
  PATCH: {
    'mcp': { paramsTuple: [ParamValue]; params: {'secret': ParamValue} }
  }
  DELETE: {
    'mcp': { paramsTuple: [ParamValue]; params: {'secret': ParamValue} }
  }
}
declare module '@adonisjs/core/types/http' {
  export interface RoutesList extends ScannedRoutes {}
}