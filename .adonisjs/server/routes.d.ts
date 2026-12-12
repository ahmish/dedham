import '@adonisjs/core/types/http'

type ParamValue = string | number | bigint | boolean

export type ScannedRoutes = {
  ALL: {
    'home': { paramsTuple?: []; params?: {} }
    'health': { paramsTuple?: []; params?: {} }
    'mcp': { paramsTuple?: []; params?: {} }
    'agent_console.show': { paramsTuple?: []; params?: {} }
    'agent_console.run': { paramsTuple?: []; params?: {} }
    'create_meetup.show': { paramsTuple?: []; params?: {} }
    'create_meetup.store': { paramsTuple?: []; params?: {} }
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
    'mcp': { paramsTuple?: []; params?: {} }
    'agent_console.show': { paramsTuple?: []; params?: {} }
    'create_meetup.show': { paramsTuple?: []; params?: {} }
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
    'mcp': { paramsTuple?: []; params?: {} }
    'agent_console.show': { paramsTuple?: []; params?: {} }
    'create_meetup.show': { paramsTuple?: []; params?: {} }
    'meetups.show': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'meetups.places': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'meetups.place_here': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'meetups.venues': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'meetups.status': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'meetups.state': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
  }
  OPTIONS: {
    'mcp': { paramsTuple?: []; params?: {} }
  }
  POST: {
    'mcp': { paramsTuple?: []; params?: {} }
    'agent_console.run': { paramsTuple?: []; params?: {} }
    'create_meetup.store': { paramsTuple?: []; params?: {} }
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
    'mcp': { paramsTuple?: []; params?: {} }
  }
  PATCH: {
    'mcp': { paramsTuple?: []; params?: {} }
  }
  DELETE: {
    'mcp': { paramsTuple?: []; params?: {} }
  }
}
declare module '@adonisjs/core/types/http' {
  export interface RoutesList extends ScannedRoutes {}
}